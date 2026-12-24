import { createHash, randomBytes } from 'node:crypto'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

/** A random word of letters and digits, 5.95 bits a character: 16 of them cannot be guessed. */
export const randomWord = (length: number): string => {
  let word = ''
  while (word.length < length) {
    for (const byte of randomBytes(length * 2)) {
      // 248 is the last multiple of 62: the bytes above it would make some letters likelier
      if (byte < 248 && word.length < length) word += ALPHABET[byte % 62]
    }
  }
  return word
}

/** What is stored of a person's token: the file must not let its reader in as them. */
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')
