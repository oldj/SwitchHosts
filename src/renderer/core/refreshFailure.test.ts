import { I18N } from '@common/i18n'
import { expect, it } from 'vitest'
import { describeRefreshFailure } from './refreshFailure'

const { lang } = new I18N('zh')
const describeFetch = (message: string) =>
  describeRefreshFailure({ code: 'fetch_failed', message }, lang)

it.each([
  [
    'Could not read the server response. Check your network connection and try again.',
    '无法读取服务器响应',
  ],
  ['Could not prepare the request. Check the URL and proxy settings.', '无法获取远程内容'],
  [
    'The request failed. Check the remote URL, network connection and proxy settings.',
    '无法获取远程内容',
  ],
  ['Invalid proxy settings. Check the proxy protocol, host and port.', '代理设置无效'],
  [
    'Could not connect to the server. Check the remote URL, network connection and proxy settings.',
    '无法连接到服务器',
  ],
  ['The request timed out. Check your network connection and try again.', '连接超时'],
  ['The server certificate has expired. Check your system date and time.', 'TLS 验证失败'],
])('classifies the cause independently of the suggested remedy in %s', (message, reason) => {
  expect(describeFetch(message)).toMatchObject({ reason, detail: message, file: false })
})

it('preserves colons and spaces in the resolved file name', () => {
  const path = '/tmp/hosts: dev.hosts'
  const error = 'No such file or directory (os error 2)'
  expect(
    describeFetch('file:///tmp/hosts%3A%20dev.hosts: read ' + path + ': ' + error),
  ).toMatchObject({
    reason: '找不到文件 hosts: dev.hosts',
    detail: path + '\n' + error,
    file: true,
  })
})

it.each(['timeout', 'network', 'certificate'])(
  'does not infer a network error from a file named %s',
  (name) => {
    const message =
      'file:///tmp/' +
      name +
      '.hosts: response body too large: 33554433 bytes exceeds limit of 33554432 bytes'
    expect(describeFetch(message)).toMatchObject({
      reason: '内容超过大小限制',
      detail: message,
      file: true,
    })
  },
)
