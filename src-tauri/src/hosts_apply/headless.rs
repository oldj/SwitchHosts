//! Privileged apply pipeline without a Tauri runtime (CLI / headless tools).

use crate::hosts_apply::{self, write::ApplyOutcome, HostsApplyError};
use crate::storage::AppState;

/// Apply aggregated hosts content: privileged write, history journal, and
/// optional `cmd_after_hosts_apply` — without tray refresh or renderer events.
pub async fn apply_aggregated_content(
    state: &AppState,
    content: &str,
) -> Result<ApplyOutcome, HostsApplyError> {
    let (write_mode, cmd_after_apply) = {
        let cfg = state.config.lock().expect("config mutex poisoned");
        (cfg.write_mode.clone(), cfg.cmd_after_hosts_apply.clone())
    };

    let content = content.to_string();
    let write_mode = write_mode.clone();
    let backup_dir = state
        .paths
        .histories_dir
        .join("hosts-encoding-backups");
    let write_result = tokio::task::spawn_blocking(move || {
        hosts_apply::apply_to_system_hosts(&content, &write_mode, &backup_dir)
    })
    .await;

    let outcome = match write_result {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => {
            if !matches!(e, HostsApplyError::Cancelled) {
                log::warn!("headless apply failed: {e}");
            }
            return Err(e);
        }
        Err(e) => {
            return Err(HostsApplyError::Io {
                message: format!("apply task failed to run: {e}"),
            });
        }
    };

    if !outcome.unchanged {
        if let Err(e) = hosts_apply::history::record_change(
            state,
            &outcome.previous_content,
            &outcome.new_content,
        ) {
            log::warn!("failed to persist system hosts history: {e}");
        }
    }

    if let Some(result) = hosts_apply::cmd_runner::run(&cmd_after_apply).await {
        let cmd_history_path = state.paths.histories_dir.join("cmd-after-apply.json");
        if let Err(e) = hosts_apply::cmd_runner::insert(&cmd_history_path, result) {
            log::warn!("failed to persist cmd-after-apply history: {e}");
        }
    }

    Ok(outcome)
}

pub async fn restore_system_hosts(outcome: &ApplyOutcome) -> Result<(), HostsApplyError> {
    let previous = outcome.previous_content.clone();
    let expected = outcome.new_content.clone();
    let bytes = outcome.previous_bytes.clone();
    tokio::task::spawn_blocking(move || {
        hosts_apply::write::restore_system_hosts(&previous, &expected, Some(&bytes))
    })
    .await
    .unwrap_or_else(|error| {
        Err(HostsApplyError::Io {
            message: error.to_string(),
        })
    })
}

pub fn system_hosts_matches_snapshot(content: &str, original_bytes: Option<&[u8]>) -> bool {
    hosts_apply::write::system_hosts_matches_snapshot(content, original_bytes)
}