export async function store(op, key, value, seconds = 7 * 86400) {
  const { VERCEL, UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token } = process.env
  if (VERCEL || url || token) {
    if (!url || !token) throw Error('Redis not configured')
    const commands = {
      remove: ['LREM', key, 1, value],
      edit: ['EVAL', "if redis.call('LINDEX',KEYS[1],ARGV[1])==ARGV[2] then redis.call('LSET',KEYS[1],ARGV[1],ARGV[3]); return 1 end; return 0",
        1, key, value?.index, value?.before, value?.next],
      set: ['SET', key, value, 'EX', seconds],
      put: ['SET', key, value],
      take: ['EVAL', "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0", 1, key, value],
      count: ['EVAL', "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n", 1, key, seconds],
      get: ['GET', key],
      del: ['DEL', key],
      list: ['LRANGE', key, 0, 19],
      add: ['EVAL', "redis.call('LPUSH',KEYS[1],ARGV[1]); return redis.call('LTRIM',KEYS[1],0,19)", 1, key, value]
    }
    const response = await fetch(url, {
      method: 'POST', signal: AbortSignal.timeout(4000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands[op])
    })
    const data = await response.json()
    if (!response.ok || data.error || !('result' in data)) throw Error('Storage unavailable')
    return data.result
  }

  const { localStore } = await import('./database.js')
  return localStore(op, key, value, seconds)
}
