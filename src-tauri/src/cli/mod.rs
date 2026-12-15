//! Headless command-line interface — same data directory and apply pipeline as the GUI.

mod gui_notify;

use std::io::{self, Read, Write};
use std::path::PathBuf;

use clap::{Parser, Subcommand};
use serde_json::{json, Value};

use crate::hosts_apply::{self, aggregate_selected_content};
use crate::http_api::{self, toggle::ToggleError};
use crate::import_export;
use crate::refresh::{self, RefreshOutcome};
use crate::import_export::preview::{Mode, Request, Sessions};
use crate::storage::{
    entries,
    manifest::Manifest,
    trashcan::Trashcan,
    AppState,
};

#[derive(Parser)]
#[command(
    name = "switchhosts-cli",
    version,
    about = "SwitchHosts command-line interface (headless)"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Show SwitchHosts version from the active data directory.
    Version,
    /// List hosts entries (flat tree, same shape as HTTP /api/list).
    List {
        #[arg(long)]
        json: bool,
    },
    /// Toggle a hosts entry on/off by id or title and apply to the system.
    Toggle {
        id_or_title: String,
    },
    /// Re-apply the current on/off selection to the system hosts file.
    Apply,
    /// Refresh a remote or domain-based entry by id or title.
    Refresh {
        id_or_title: String,
    },
    /// Read or write local entry content.
    Content {
        #[command(subcommand)]
        cmd: ContentCmd,
    },
    /// Show the current system hosts file.
    System,
    /// Show resolved data directory path.
    DataDir,
    /// Read or export configuration / backups.
    Config {
        #[command(subcommand)]
        cmd: Option<ConfigCmd>,
    },
    /// Import hosts backup JSON into the data directory.
    Import {
        #[arg(short, long)]
        file: PathBuf,
    },
    /// Export hosts backup JSON.
    Export {
        #[arg(short, long)]
        file: PathBuf,
    },
    /// Trashcan operations.
    Trash {
        #[command(subcommand)]
        cmd: TrashCmd,
    },
}

#[derive(Subcommand)]
enum ContentCmd {
    Show { id_or_title: String },
    Set {
        id_or_title: String,
        #[arg(short, long)]
        file: Option<PathBuf>,
    },
}

#[derive(Subcommand)]
enum ConfigCmd {
    Show {
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum TrashCmd {
    List {
        #[arg(long)]
        json: bool,
    },
}

pub fn run() -> i32 {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("warn")).init();
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    match rt.block_on(run_async(Cli::parse())) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("error: {e}");
            1
        }
    }
}

async fn run_async(cli: Cli) -> Result<(), String> {
    let state = AppState::bootstrap().map_err(|e| e.to_string())?;
    let mut notify_gui = false;
    match cli.command {
        Commands::Version => {
            let manifest = state.read_manifest().map_err(|e| e.to_string())?;
            let _ = manifest;
            println!(env!("SWH_VERSION"));
        }
        Commands::List { json } => cmd_list(&state, json)?,
        Commands::Toggle { id_or_title } => {
            cmd_toggle(&state, &id_or_title).await?;
            notify_gui = true;
        }
        Commands::Apply => {
            cmd_apply(&state).await?;
            notify_gui = true;
        }
        Commands::Refresh { id_or_title } => {
            cmd_refresh(&state, &id_or_title).await?;
            notify_gui = true;
        }
        Commands::Content { cmd } => match cmd {
            ContentCmd::Show { id_or_title } => cmd_content_show(&state, &id_or_title)?,
            ContentCmd::Set {
                id_or_title,
                file,
            } => {
                cmd_content_set(&state, &id_or_title, file)?;
                notify_gui = true;
            }
        },
        Commands::System => cmd_system()?,
        Commands::DataDir => println!("{}", state.paths.root.display()),
        Commands::Config { cmd } => match cmd {
            Some(ConfigCmd::Show { json }) => cmd_config_show(&state, json)?,
            None => cmd_config_show(&state, true)?,
        },
        Commands::Import { file } => {
            cmd_import(&state, &file)?;
            notify_gui = true;
        }
        Commands::Export { file } => cmd_export(&state, &file)?,
        Commands::Trash { cmd } => match cmd {
            TrashCmd::List { json } => cmd_trash_list(&state, json)?,
        },
    }
    if notify_gui {
        gui_notify::notify_gui_storage_changed();
    }
    Ok(())
}

fn cmd_list(state: &AppState, json: bool) -> Result<(), String> {
    let manifest = state.read_manifest().map_err(|e| e.to_string())?;
    let flat = http_api::flatten_manifest(&manifest.root);
    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({ "success": true, "data": flat }))
                .map_err(|e| e.to_string())?
        );
        return Ok(());
    }
    if flat.is_empty() {
        println!("(no entries)");
        return Ok(());
    }
    print_table_header();
    for (i, node) in flat.iter().enumerate() {
        let title = node.get("title").and_then(Value::as_str).unwrap_or("-");
        let id = node.get("id").and_then(Value::as_str).unwrap_or("-");
        let on = node
            .get("on")
            .and_then(Value::as_bool)
            .map(|b| if b { "true" } else { "false" })
            .unwrap_or("-");
        println!("{i:<4} {title:<24} {id:<38} {on}");
    }
    Ok(())
}

fn print_table_header() {
    println!("{:<4} {:<24} {:<38} {}", "#", "title", "id", "on");
    println!("{}", "-".repeat(80));
}

async fn cmd_toggle(state: &AppState, id_or_title: &str) -> Result<(), String> {
    let id = resolve_id(state, id_or_title)?;
    match http_api::toggle::headless_toggle(state, &id).await {
        Ok(()) => {
            println!("ok");
            Ok(())
        }
        Err(e) => Err(toggle_message(&e)),
    }
}

async fn cmd_apply(state: &AppState) -> Result<(), String> {
    state.require_data_dir_usable().map_err(|e| e.to_string())?;
    let (remove_duplicate, write_mode) = {
        let cfg = state.config.lock().expect("config mutex poisoned");
        (cfg.remove_duplicate_records, cfg.write_mode.clone())
    };
    if write_mode.is_empty() {
        return Err("write mode is not set; configure it in the GUI first".into());
    }
    let manifest = {
        let _guard = state.lock_store().map_err(|e| e.to_string())?;
        Manifest::load(&state.paths).map_err(|e| e.to_string())?
    };
    let content = aggregate_selected_content(&manifest.root, &state.paths, remove_duplicate)
        .map_err(|e| e.to_string())?;
    hosts_apply::headless::apply_aggregated_content(state, &content)
        .await
        .map_err(|e| e.to_string())?;
    println!("ok");
    Ok(())
}

async fn cmd_refresh(state: &AppState, id_or_title: &str) -> Result<(), String> {
    state.require_data_dir_usable().map_err(|e| e.to_string())?;
    let id = resolve_id(state, id_or_title)?;
    match refresh::refresh_one_headless(state, &id).await {
        Ok(outcome) => {
            let changed = matches!(outcome, RefreshOutcome::Updated { .. });
            println!("{}", serde_json::to_string(&json!({ "success": true, "changed": changed })).unwrap());
            Ok(())
        }
        Err(e) => {
            let v = e.into_renderer_value();
            Err(v
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("refresh failed")
                .to_string())
        }
    }
}

fn cmd_content_show(state: &AppState, id_or_title: &str) -> Result<(), String> {
    let id = resolve_id(state, id_or_title)?;
    let content = entries::read_entry(&state.paths.entries_dir, &id).map_err(|e| e.to_string())?;
    print!("{content}");
    if !content.ends_with('\n') {
        println!();
    }
    Ok(())
}

fn cmd_content_set(
    state: &AppState,
    id_or_title: &str,
    file: Option<PathBuf>,
) -> Result<(), String> {
    state.require_data_dir_usable().map_err(|e| e.to_string())?;
    let id = resolve_id(state, id_or_title)?;
    let body = match file {
        Some(path) => std::fs::read_to_string(&path).map_err(|e| e.to_string())?,
        None => {
            let mut buf = String::new();
            io::stdin().read_to_string(&mut buf).map_err(|e| e.to_string())?;
            buf
        }
    };
    let _guard = state.lock_store().map_err(|e| e.to_string())?;
    entries::write_entry(&state.paths.entries_dir, &id, &body).map_err(|e| e.to_string())?;
    println!("ok");
    Ok(())
}

fn cmd_system() -> Result<(), String> {
    let path = hosts_apply::write::system_hosts_path().map_err(|e| e.to_string())?;
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let text = crate::hosts_text::decode_system(&bytes).map_err(|e| e.to_string())?;
    print!("{text}");
    if !text.ends_with('\n') {
        println!();
    }
    Ok(())
}

fn cmd_config_show(state: &AppState, json: bool) -> Result<(), String> {
    let cfg = state.config.lock().expect("config mutex poisoned").clone();
    let value = serde_json::to_value(cfg).map_err(|e| e.to_string())?;
    if json {
        println!("{}", serde_json::to_string_pretty(&value).map_err(|e| e.to_string())?);
    } else {
        writeln!(io::stdout(), "{value:#}").map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn cmd_import(state: &AppState, file: &PathBuf) -> Result<(), String> {
    state.require_data_dir_usable().map_err(|e| e.to_string())?;
    if state.application_recovery.is_pending() {
        return Err("resolve pending hosts application recovery in the GUI first".into());
    }
    let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
    let draft = import_export::preview::parse(&bytes).map_err(|e| e.to_string())?;
    let sessions = Sessions::default();
    let name = file
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("import")
        .to_string();
    let _guard = state.lock_store().map_err(|e| e.to_string())?;
    let preview = sessions
        .prepare(draft, name, &state.paths)
        .map_err(|e| e.to_string())?;
    sessions
        .commit(
            Request {
                id: preview.id,
                mode: Mode::Replace,
                selected: vec![],
                folder_name: None,
                confirmed: true,
            },
            &state.paths,
        )
        .map_err(|e| e.to_string())?;
    println!("ok");
    Ok(())
}

fn cmd_export(state: &AppState, file: &PathBuf) -> Result<(), String> {
    import_export::export_to_file(file, &state.paths).map_err(|e| e.to_string())?;
    println!("ok");
    Ok(())
}

fn cmd_trash_list(state: &AppState, json: bool) -> Result<(), String> {
    let trash = Trashcan::load(&state.paths.trashcan_file).map_err(|e| e.to_string())?;
    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&trash.items).map_err(|e| e.to_string())?
        );
    } else if trash.items.is_empty() {
        println!("(empty)");
    } else {
        for item in &trash.items {
            let title = item.get("title").and_then(Value::as_str).unwrap_or("-");
            let id = item.get("id").and_then(Value::as_str).unwrap_or("-");
            println!("{title}\t{id}");
        }
    }
    Ok(())
}

fn resolve_id(state: &AppState, id_or_title: &str) -> Result<String, String> {
    let manifest = state.read_manifest().map_err(|e| e.to_string())?;
    let flat = http_api::flatten_manifest(&manifest.root);
    if flat
        .iter()
        .any(|n| n.get("id").and_then(Value::as_str) == Some(id_or_title))
    {
        return Ok(id_or_title.to_string());
    }
    let matches: Vec<_> = flat
        .iter()
        .filter(|n| {
            n.get("title")
                .and_then(Value::as_str)
                .map(|t| t.eq_ignore_ascii_case(id_or_title))
                .unwrap_or(false)
        })
        .collect();
    match matches.len() {
        0 => Err(format!("not found: {id_or_title}")),
        1 => Ok(matches[0]
            .get("id")
            .and_then(Value::as_str)
            .unwrap()
            .to_string()),
        _ => Err(format!("ambiguous title {:?}; use id", id_or_title)),
    }
}

fn toggle_message(error: &ToggleError) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_id_prefers_exact_id() {
        let root = vec![json!({
            "id": "abc",
            "title": "dev",
            "type": "local",
            "on": true
        })];
        let id = resolve_id_in_tree(&root, "abc").unwrap();
        assert_eq!(id, "abc");
    }

    fn resolve_id_in_tree(root: &[Value], key: &str) -> Result<String, String> {
        let flat = http_api::flatten_manifest(root);
        if flat
            .iter()
            .any(|n| n.get("id").and_then(Value::as_str) == Some(key))
        {
            return Ok(key.to_string());
        }
        let matches: Vec<_> = flat
            .iter()
            .filter(|n| {
                n.get("title")
                    .and_then(Value::as_str)
                    .map(|t| t.eq_ignore_ascii_case(key))
                    .unwrap_or(false)
            })
            .collect();
        match matches.len() {
            0 => Err(format!("not found: {key}")),
            1 => Ok(matches[0]
                .get("id")
                .and_then(Value::as_str)
                .unwrap()
                .to_string()),
            _ => Err(format!("ambiguous title {key}")),
        }
    }
}