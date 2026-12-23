function clean(value) {
  return (value || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim()
}

export function redisConfig() {
  const env = process.env
  const url = clean(env.UPSTASH_REDIS_REST_URL)
  const token = clean(env.UPSTASH_REDIS_REST_TOKEN)
  if (url && token) return { url, token }
  const kvUrl = clean(env.KV_REST_API_URL)
  const kvToken = clean(env.KV_REST_API_TOKEN)
  if (kvUrl && kvToken) return { url: kvUrl, token: kvToken }
  if (env.VERCEL || url || token || kvUrl || kvToken) {
    return { url: url || kvUrl, token: '' }
  }
  return null
}

function redisFailure(command, reason, status) {
  // Never log the token, request arguments, URL or the raw Redis response.
  console.warn('redis', command, reason, status || '')
  throw Error('Redis unavailable')
}

export async function redisCommand(config, args, timeout = 5000) {
  const { url, token } = config
  const command = args[0]
  if (!url || !token) redisFailure(command, 'missing_configuration')
  if (!/^https:\/\/[^/\s?#]+\/?$/.test(url)) redisFailure(command, 'invalid_rest_url')
  let response
  try {
    response = await fetch(url, {
      method: 'POST', signal: AbortSignal.timeout(timeout), redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(args.map(String))
    })
  } catch (error) {
    redisFailure(command, error.name === 'TimeoutError' ? 'timeout' : 'connection_failed')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data || typeof data !== 'object' || data.error || !('result' in data)) {
    const message = String(data?.error || '')
    let reason = 'invalid_response'
    if (response.status === 401 || /WRONGPASS|NOAUTH/i.test(message)) reason = 'authentication_failed'
    else if (response.status === 403 || /NOPERM|READONLY|read.only|permission/i.test(message)) reason = 'permission_denied'
    else if (response.status === 429 || /quota|limit exceeded/i.test(message)) reason = 'redis_limit'
    else if (/WRONGTYPE/i.test(message)) reason = 'wrong_key_type'
    else if (data?.error) reason = 'command_failed'
    redisFailure(command, reason, response.status)
  }
  return data.result
}

export async function store(op, key, value, seconds = 7 * 86400) {
  const config = redisConfig()
  if (config) {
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
    return redisCommand(config, commands[op])
  }

  const { localStore } = await import('./database.js')
  return localStore(op, key, value, seconds)
}
