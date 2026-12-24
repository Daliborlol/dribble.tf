/**
 * A token bucket: `rate` tokens come back per second, up to `burst`. take() is false when there are not enough left,
 * and takes nothing then.
 */
export class Bucket {
  private readonly rate: number
  private readonly burst: number
  private tokens: number
  private at: number

  constructor(rate: number, burst: number, now = Date.now()) {
    this.rate = rate
    this.burst = burst
    this.tokens = burst
    this.at = now
  }

  take(count = 1, now = Date.now()): boolean {
    this.refill(now)
    if (this.tokens < count) return false
    this.tokens -= count
    return true
  }

  /** Takes `count` even when there are not enough left: a debt that has to come back first. */
  charge(count: number, now = Date.now()) {
    this.refill(now)
    this.tokens -= count
  }

  /** How long until the debt is paid, in ms. */
  get debtMs(): number {
    return this.tokens < 0 ? (-this.tokens / this.rate) * 1000 : 0
  }

  /** Full again: forgetting this bucket changes nothing. */
  isFull(now = Date.now()): boolean {
    this.refill(now)
    return this.tokens >= this.burst
  }

  private refill(now: number) {
    // The clock can be set back
    const seconds = Math.max(0, now - this.at) / 1000
    this.tokens = Math.min(this.burst, this.tokens + seconds * this.rate)
    this.at = now
  }
}

/** One bucket per key (an address). The keys whose bucket is full again are forgotten. */
export class KeyedBuckets {
  private readonly rate: number
  private readonly burst: number
  private buckets = new Map<string, Bucket>()

  constructor(rate: number, burst: number) {
    this.rate = rate
    this.burst = burst
  }

  take(key: string, count = 1, now = Date.now()): boolean {
    let bucket = this.buckets.get(key)
    if (!bucket) {
      if (this.buckets.size >= 10_000) this.sweep(now)
      bucket = new Bucket(this.rate, this.burst, now)
      this.buckets.set(key, bucket)
    }
    return bucket.take(count, now)
  }

  sweep(now = Date.now()) {
    for (const [key, bucket] of this.buckets) if (bucket.isFull(now)) this.buckets.delete(key)
  }

  get size() {
    return this.buckets.size
  }
}

/** Counts what is open at the same time by key, up to `limit` for each. */
export class OpenCount {
  private readonly limit: number
  private readonly counts = new Map<string, number>()

  constructor(limit: number) {
    this.limit = limit
  }

  /** False when this key has its limit open already. Call release() once for every true. */
  take(key: string): boolean {
    const count = this.counts.get(key) ?? 0
    if (count >= this.limit) return false
    this.counts.set(key, count + 1)
    return true
  }

  release(key: string) {
    const count = (this.counts.get(key) ?? 1) - 1
    if (count > 0) this.counts.set(key, count)
    else this.counts.delete(key)
  }
}

/**
 * What the limits count a visitor by: the IPv4 address, or the first half of an IPv6 address, because every line has at
 * least that many addresses of its own.
 */
export const visitorKey = (address: string): string => {
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address)?.[1]
  if (v4) return v4
  if (!address.includes(':')) return address
  const [head, tail] = address.toLowerCase().split('%')[0].split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups =
    tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return `${groups
    .slice(0, 4)
    .map(group => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`
}
