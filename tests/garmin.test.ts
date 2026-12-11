import assert from 'node:assert/strict'
import { test, mock, afterEach } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { GarminRequestError, getGarminActivities, getGarminActivityFit } from '../lib/garmin'
import { readLimitedResponse } from '../lib/limited-response'
import { createEricHealthMcpServer } from '../lib/mcp-server'
import { nativeWorkoutFit, workoutFit, zipFile } from './fixtures'

afterEach(() => mock.restoreAll())

function mockGarminFetch(handler: typeof globalThis.fetch) {
  process.env.UPSTASH_REDIS_KV_REST_API_URL = 'https://redis.invalid'
  process.env.UPSTASH_REDIS_KV_REST_API_TOKEN = 'test-only'
  const cached = { accessToken: 'cached-test-token', expiresAt: Date.now() + 3600_000 }
  let cacheReads = 0
  const fetch = mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, options?: RequestInit) => {
    if (String(url).startsWith('https://redis.invalid')) {
      const body = JSON.parse(String(options?.body))
      const command = (cmd: string[]) => {
        if (cmd[0].toLowerCase() === 'get') { cacheReads++; return { result: JSON.stringify(cached) } }
        return { result: cmd[0].toLowerCase() === 'set' ? 'OK' : 1 }
      }
      return Response.json(Array.isArray(body[0]) ? body.map(command) : command(body))
    }
    return handler(url, options)
  })
  return { fetch, reads: () => cacheReads }
}

test('FIT download reuses cached token, fixed Garmin host, no-store, redirect block and deadline', async () => {
  let downloads = 0
  const cache = mockGarminFetch(async (url, options) => {
    downloads++
    assert.equal(url, 'https://personal.connectapi.garmin.com/download-service/files/activity/123')
    assert.deepEqual(options?.headers, { Authorization: 'Bearer cached-test-token' })
    assert.equal(options?.redirect, 'error')
    assert.equal(options?.cache, 'no-store')
    assert.ok(options?.signal instanceof AbortSignal)
    return new Response(zipFile(workoutFit()))
  })
  const result = await getGarminActivityFit(123)
  assert.ok(result.available)
  assert.equal(result.activityId, 123)
  assert.equal(result.fitRecordCount, 5)
  assert.equal(downloads, 1)
  assert.equal(cache.reads(), 1)
})

test('401 refreshes existing token cache once, retries and handles upstream failures', async () => {
  const fresh = `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.test`
  process.env.GARMIN_API_KEY = 'test-key'
  let attempts = 0
  mockGarminFetch(async (url: RequestInfo | URL, options?: RequestInit) => {
    if (String(url).includes('personalapitoken-service')) {
      assert.equal(options?.method, 'POST')
      assert.deepEqual(options?.headers, { Authorization: 'ApiKey test-key' })
      return new Response(JSON.stringify({ access_token: fresh }))
    }
    if (attempts++ === 0) return new Response('', { status: 401 })
    assert.deepEqual(options?.headers, { Authorization: `Bearer ${fresh}` })
    return new Response(zipFile(workoutFit()))
  })
  assert.equal((await getGarminActivityFit(123)).available, true)
  assert.equal(attempts, 2)
  mockGarminFetch(async () => new Response('', { status: 503 }))
  await assert.rejects(getGarminActivityFit(123), /HTTP 503/)
})

test('activity listing remains JSON and never downloads FIT without an ID', async () => {
  mockGarminFetch(async url => {
    assert.equal(url, 'https://personal.connectapi.garmin.com/activitylist-service/activities/search/activities?start=0&limit=10')
    return Response.json([{ activityId: 123, activityName: 'Run' }])
  })
  assert.deepEqual(await getGarminActivities(10), [{ activityId: 123, activityName: 'Run' }])
  await assert.rejects(getGarminActivityFit(-1), /Invalid/)
})

test('Garmin failures distinguish cache, key configuration, token exchange and activity response', async () => {
  const expectFailure = (stage: GarminRequestError['stage'], status?: number) =>
    (error: unknown) => error instanceof GarminRequestError && error.stage === stage && error.status === status

  const previousUrl = process.env.UPSTASH_REDIS_KV_REST_API_URL
  const previousKey = process.env.GARMIN_API_KEY
  try {
    delete process.env.UPSTASH_REDIS_KV_REST_API_URL
    await assert.rejects(getGarminActivities(), expectFailure('token_cache'))

    delete process.env.GARMIN_API_KEY
    const first = mockGarminFetch(async () => new Response(null, { status: 401 }))
    await assert.rejects(getGarminActivities(), expectFailure('key_configuration'))
    first.fetch.mock.restore()

    process.env.GARMIN_API_KEY = 'synthetic-key'
    const rejected = mockGarminFetch(async url => new Response(null, {
      status: String(url).includes('personalapitoken-service') ? 403 : 401,
    }))
    await assert.rejects(getGarminActivities(), expectFailure('token_exchange', 403))
    rejected.fetch.mock.restore()

    const invalidToken = mockGarminFetch(async url => String(url).includes('personalapitoken-service')
      ? new Response('invalid token response')
      : new Response(null, { status: 401 }))
    await assert.rejects(getGarminActivities(), expectFailure('token_response', 200))
    invalidToken.fetch.mock.restore()

    const failedList = mockGarminFetch(async () => new Response(null, { status: 503 }))
    await assert.rejects(getGarminActivities(), expectFailure('activity_request', 503))
    failedList.fetch.mock.restore()

    mockGarminFetch(async () => new Response('invalid activity response'))
    await assert.rejects(getGarminActivities(), expectFailure('activity_response', 200))
  } finally {
    if (previousUrl === undefined) delete process.env.UPSTASH_REDIS_KV_REST_API_URL
    else process.env.UPSTASH_REDIS_KV_REST_API_URL = previousUrl
    if (previousKey === undefined) delete process.env.GARMIN_API_KEY
    else process.env.GARMIN_API_KEY = previousKey
  }
})

test('streamed size limit works with absent or misleading Content-Length, and empty bodies', async () => {
  for (const headers of [{}, { 'content-length': '1' }, { 'content-length': '100' }] as Record<string, string>[]) {
    await assert.rejects(readLimitedResponse(new Response(new Uint8Array(20), { headers }), 10), /limit/)
  }
  await assert.rejects(readLimitedResponse(new Response(null), 10), /empty/)
  assert.equal((await readLimitedResponse(new Response('123'), 10)).length, 3)
})

test('MCP retains Oura and only exposes Garmin with feature flag AND authorized scope', async () => {
  for (const [enabled, scope] of [['false', true], ['true', false], ['true', true]] as const) {
    process.env.GARMIN_MCP_ENABLED = enabled
    const server = createEricHealthMcpServer(scope)
    const client = new Client({ name: 'test', version: '1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    try {
      const names = (await client.listTools()).tools.map(t => t.name)
      assert.ok(names.includes('get_oura_summary'))
      assert.equal(names.includes('get_garmin_activities'), enabled === 'true' && scope)
      if (enabled === 'true' && scope) {
        mockGarminFetch(async () => new Response(zipFile(workoutFit())))
        const result = await client.callTool({ name: 'get_garmin_activities', arguments: { activityId: 123, maxSamples: 2 } })
        assert.ok(Array.isArray(result.content))
        const first = result.content[0] as { type: string; text: string }
        const fit = JSON.parse(first.text)
        assert.equal(fit.samples.length, 2)
        assert.equal(fit.nextStartSeconds, 2)
        const invalid = await client.callTool({ name: 'get_garmin_activities', arguments: { activityId: 123, maxSamples: 2001 } })
        assert.equal(invalid.isError, true)
        mockGarminFetch(async () => new Response(zipFile(nativeWorkoutFit({ sampleCount: 8 }))))
        const detailed = await client.callTool({ name: 'get_garmin_activities', arguments: {
          activityId: 123, everySeconds: 2, maxSamples: 2, startSeconds: 1,
          lapStartIndex: 1, maxLaps: 2,
        } })
        assert.equal(detailed.isError, undefined)
        const detail = JSON.parse((detailed.content as { text: string }[])[0].text)
        assert.deepEqual(detail.samples.map((row: number[]) => row[1]), [1, 3])
        assert.equal(detail.columns[8], 'groundContactTimeMs')
        assert.equal(detail.samples[0][8], 255.5)
        assert.deepEqual(detail.laps.map((lap: { lapIndex: number }) => lap.lapIndex), [1, 2])
        assert.equal(detail.laps[0].avgVerticalOscillationCm, 10.14)
        assert.equal(detail.nextStartSeconds, 5)
        assert.equal(detail.nextLapStartIndex, 3)
        assert.ok(Buffer.byteLength((detailed.content as { text: string }[])[0].text) < 512 * 1024)
        const next = await client.callTool({ name: 'get_garmin_activities', arguments: {
          activityId: 123, everySeconds: 2, maxSamples: 2, startSeconds: detail.nextStartSeconds,
          lapStartIndex: detail.nextLapStartIndex, maxLaps: 2,
        } })
        const nextDetail = JSON.parse((next.content as { text: string }[])[0].text)
        assert.deepEqual(nextDetail.samples.map((row: number[]) => row[1]), [5, 7])
        assert.deepEqual(nextDetail.laps.map((lap: { lapIndex: number }) => lap.lapIndex), [3])
        assert.equal(nextDetail.nextLapStartIndex, null)
        for (const args of [{ maxLaps: 101 }, { lapStartIndex: -1 }]) {
          const invalidLaps = await client.callTool({ name: 'get_garmin_activities', arguments: { activityId: 123, ...args } })
          assert.equal(invalidLaps.isError, true)
        }
      }
    } finally {
      await client.close()
      await server.close()
    }
  }
})

test('historical discovery is one bounded local-date page, with no FIT downloads', async()=>{
  mockGarminFetch(async url=>{
    const query=new URL(String(url))
    assert.equal(query.pathname,'/activitylist-service/activities/search/activities')
    assert.deepEqual(Object.fromEntries(query.searchParams),{start:'2',limit:'1',startDate:'2026-10-01',endDate:'2026-10-31'})
    return Response.json([{activityId:12,startTimeLocal:'2026-10-31 23:59:59'}])
  })
  const range={startDate:'2026-10-01',endDate:'2026-10-31',offset:2}
  assert.deepEqual(await getGarminActivities(1,range),{activities:[{activityId:12,startTimeLocal:'2026-10-31 23:59:59'}],nextOffset:3})
  await assert.rejects(getGarminActivities(1,{...range,endDate:'2026-11-01'}))
  mockGarminFetch(async()=>Response.json([{activityId:13,startTimeLocal:'2026-11-01 00:00:00'}]))
  await assert.rejects(getGarminActivities(1,range),/Unexpected Garmin date range/)
})
