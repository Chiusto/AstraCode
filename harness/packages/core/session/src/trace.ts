import { randomBytes } from 'node:crypto'
// 使用 Node.js 内置的 crypto 模块生成密码学安全的随机字节，
// 保证高并发下生成的 ID 具备极强的随机性，避免碰撞。

export function createTraceId(): string {
    const bytes = randomBytes(16)
    
    // 全零的 trace-id 是无效值
    // 但这里没有用循环去重新生成全部随机数
    // 而是直接检查第一个字节——如果为 0 就强制设为 1
    if (bytes[0] === 0) bytes[0] = 1

    // 将 16 字节的 Buffer 编码为 32 位小写十六进制字符串（例如 01a3f9c2...）并返回
    return bytes.toString('hex')
}

