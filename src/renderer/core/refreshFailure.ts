import type { IOperationResult } from '@common/data'
import type { LanguageDict } from '@common/types'

export function describeRefreshFailure(
  { code, message }: Pick<IOperationResult, 'code' | 'message'>,
  lang: LanguageDict,
) {
  const raw = message || String(code ?? lang.unknown_error)
  const file = raw.startsWith('file://')
  // The backend includes the original URI and native path. Split at the
  // final separator because the resolved file name can itself contain ": ".
  const read = file && code !== 'apply_failed' && raw.match(/: read (.+): (.+)$/s)
  if (read) {
    const [, path, error] = read
    const missing = /os error [23]\)|no such file|not found/i.test(error)
    return {
      reason: missing
        ? lang.refresh_missing_file.replace('{0}', () => path.split(/[\\/]/).pop() || path)
        : lang.refresh_read_failed,
      hint: missing ? lang.refresh_check_file : lang.refresh_check_source,
      detail: path + '\n' + error,
      file: true,
    }
  }

  // The second sentence often recommends checking networking or the
  // proxy, even if the request reached the server. Classify the cause alone.
  const cause = raw.split('. ', 1)[0]
  let reason = lang.refresh_fetch_failed
  let hint = lang.refresh_check_source
  if (code === 'apply_failed') {
    reason = lang.refresh_apply_failed
    hint = ''
  } else if (code === 'domain_partial' || code === 'domain_failed') {
    reason = lang.domain_resolution_incomplete
    hint = ''
  } else if (code === 'source_changed') {
    reason = lang.storage_conflict
    hint = ''
  } else if (code === 'storage_failed') {
    reason = lang.refresh_storage_failed
    hint = ''
  } else if (code === 'no_url' || code === 'invalid_url') {
    reason = lang.refresh_invalid_url
  } else if (/(?:^|: )response body too large: \d+ bytes exceeds limit of \d+ bytes$/.test(raw)) {
    reason = lang.refresh_too_large
  } else if (file) {
    reason = lang.refresh_read_failed
  } else if (/^Invalid proxy settings/i.test(cause)) {
    reason = lang.refresh_invalid_proxy
    hint = lang.refresh_check_network
  } else if (/^Could not read the server response/i.test(cause)) {
    reason = lang.refresh_response_failed
    hint = lang.refresh_check_network
  } else if (/timed? out|timeout/i.test(cause)) {
    reason = lang.refresh_timeout
    hint = lang.refresh_check_network
  } else if (/^HTTP \d{3}$/.test(raw)) {
    reason = raw
  } else if (/certificate|\bTLS\b/i.test(raw)) {
    reason = lang.refresh_tls_failed
  } else if (
    /^(?:Could not connect to the server|Network unavailable|Connection refused)/i.test(cause)
  ) {
    reason = lang.refresh_network_failed
    hint = lang.refresh_check_network
  }
  return { reason, hint, detail: raw, file }
}
