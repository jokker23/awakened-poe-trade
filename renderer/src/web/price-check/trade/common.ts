import { shallowReactive } from 'vue'
import type { ItemFilters, FilterOrGroup } from '../filters/interfaces'
import { AppConfig } from '@/web/Config'
import type { PriceCheckWidget } from '@/web/overlay/interfaces'
import { RateLimiter } from './RateLimiter'
import { ParsedItem } from '@/parser'
export { poeWebApi as getTradeEndpoint } from '@/web/Config'

export interface Account {
  name: string
  lastCharacterName: string
  online?: {
    status?: 'afk'
  }
}

export type TradeResponse<T> = (T & { error?: null }) | {
  error: {
    code: number
    message: string
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function apiToSatisfySearch (item: ParsedItem, stats: FilterOrGroup[], filters: ItemFilters): 'trade' | 'bulk' {
  if (stats.some(s => s.group ? !s.meta.disabled : !s.disabled)) {
    return 'trade'
  }

  return tradeTag(item) != null ? 'bulk' : 'trade'
}

export function tradeTag (item: ParsedItem): string | undefined {
  return item.info.tradeTag
}

export const RATE_LIMIT_RULES = {
  SEARCH: shallowReactive(new Set<RateLimiter>()),
  EXCHANGE: shallowReactive(new Set<RateLimiter>()),
  FETCH: shallowReactive(new Set<RateLimiter>())
}

export function adjustRateLimits (clientLimits: Set<RateLimiter>, headers: Headers): void {
  if (!headers.has('x-rate-limit-rules')) return

  const rules = headers.get('x-rate-limit-rules')!.split(',')

  _adjustRateLimits(
    clientLimits,
    rules.map(rule => headers.get(`x-rate-limit-${rule}`)!).join(','),
    rules.map(rule => headers.get(`x-rate-limit-${rule}-state`)!).join(',')
  )
}

function _adjustRateLimits (clientLimits: Set<RateLimiter>, limitStr: string, stateStr: string): void {
  /* eslint-disable no-console, @typescript-eslint/no-unused-expressions */

  const DEBUG = false
  const DESYNC_FIX = AppConfig<PriceCheckWidget>('price-check')!.apiLatencySeconds

  const limitRuleState = stateStr
    .split(',')
    .map(rule => rule.split(':'))
    .map(rule => Number(rule[0]))
  const limitRule = limitStr
    .split(',')
    .map(rule => rule.split(':'))
    .map((rule, idx) => ({
      max: Number(rule[0]),
      window: Number(rule[1]) + DESYNC_FIX,
      state: limitRuleState[idx]
    }))

  // a malformed header tells us nothing about the server's state, and acting on
  // it would destroy live limiters or seed bogus ones. leave everything as-is.
  if (limitRule.some(rule =>
    !Number.isFinite(rule.max) ||
    !Number.isFinite(rule.window) ||
    !Number.isFinite(rule.state))
  ) {
    DEBUG && console.warn('Ignoring malformed rate limit headers', limitStr, stateStr)
    return
  }

  // destroy
  for (const limit of clientLimits) {
    const isActive = limitRule.some(serverLimit => limit.isEqualLimit(serverLimit))
    if (!isActive) {
      clientLimits.delete(limit)
      limit.destroy()
      DEBUG && console.log('Destroy', limit.toString())
    }
  }

  // compare client<>server state
  for (const limit of clientLimits) {
    const serverLimit = limitRule.find(serverLimit => limit.isEqualLimit(serverLimit))!
    const delta = (serverLimit.state - limit.stack.length)

    if (delta === 0) {
      DEBUG && console.log('Limits are in sync')
    } else {
      DEBUG && console.warn(`Rate limit state differs by ${delta}, following server.`)
      limit.syncToServerState(serverLimit.state)
    }
  }

  // add new
  serverLimits:
  for (const serverLimit of limitRule) {
    for (const limit of clientLimits) {
      if (limit.isEqualLimit(serverLimit)) continue serverLimits
    }

    const rl = new RateLimiter(serverLimit.max, serverLimit.window)
    clientLimits.add(rl)
    DEBUG && console.log('Add', rl.toString())

    rl.syncToServerState(serverLimit.state)
  }

  /* eslint-enable */
}

export function preventQueueCreation (_targets: Array<{ count: number, limiters: Iterable<RateLimiter> }>) {
  // no-op: skip the pre-flight queue-time estimator that throws
  // "Retry after Ns". Requests still go through RateLimiter.waitMulti
  // and adjustRateLimits, so we still respect the actual server-reported
  // rate limits — we just queue silently instead of erroring upfront.
}
