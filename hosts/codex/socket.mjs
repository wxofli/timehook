// A single local WebSocket for `codex --remote unix://…`. No TCP listener,
// extensions or reconnects. The directory is private and the server closes
// as soon as the TUI connects. Only masked, complete text frames are accepted.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'

function encode(payload, opcode = 1) {
  const n = payload.length
  const header = Buffer.alloc(n < 126 ? 2 : n <= 65535 ? 4 : 10)
  header[0] = 128 | opcode
  header[1] = n < 126 ? n : n <= 65535 ? 126 : 127
  if (header.length === 4) header.writeUInt16BE(n, 2)
  if (header.length === 10) header.writeBigUInt64BE(BigInt(n), 2)
  return Buffer.concat([header, payload])
}

function frames(socket, receive) {
  let buffer = Buffer.alloc(0)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  return chunk => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 15
      const size = buffer[1] & 127
      const start = size === 127 ? 14 : size === 126 ? 8 : 6
      if ((buffer[0] & 240) !== 128 || !(buffer[1] & 128) ||
          ![1, 8, 9, 10].includes(opcode) || (opcode >= 8 && size > 125)) return socket.destroy()
      if (buffer.length < start) return
      const length = size === 127 ? Number(buffer.readBigUInt64BE(2)) : size === 126 ? buffer.readUInt16BE(2) : size
      if (length > 32 * 1024 * 1024) return socket.destroy()
      if (buffer.length < start + length) return
      const payload = buffer.subarray(start, start + length)
      for (let i = 0; i < length; i++) payload[i] ^= buffer[start - 4 + (i % 4)]
      buffer = buffer.subarray(start + length)
      if (opcode === 8) return socket.end(encode(payload, 8))
      if (opcode === 9) socket.write(encode(payload, 10))
      if (opcode === 1) {
        try { receive(JSON.parse(decoder.decode(payload))) } catch { return socket.destroy() }
      }
    }
  }
}

export async function listen(path, connect, onClose) {
  let client
  const server = createServer((req, res) => res.writeHead(404).end())
  server.on('upgrade', (req, socket, head) => {
    const key = req.headers['sec-websocket-key']
    if (client || req.headers.origin || req.headers.upgrade?.toLowerCase() !== 'websocket' ||
        !key || req.headers['sec-websocket-version'] !== '13') return socket.destroy()
    client = socket
    server.close()
    socket.once('close', onClose)
    socket.on('error', () => socket.destroy())
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`)
    const receive = connect(frame => socket.write(encode(Buffer.from(JSON.stringify(frame)))))
    const read = frames(socket, receive)
    socket.on('data', read)
    if (head.length) read(head)
  })
  server.listen(path)
  await once(server, 'listening')
  return () => {
    server.close()
    server.closeAllConnections()
    client?.destroy()
  }
}
