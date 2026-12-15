import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkinWindow } from '../lib/quota.mjs'

test('An ineligible task must not advertise a claimable reward', () => {
  const [window] = checkinWindow({ found: true, claimed: false, claimable: false, points: 200 })
  assert.match(window.name, /未满足领取条件/)
  assert.doesNotMatch(window.name, /可领.*200/)
  assert.equal(window.credit, undefined)
})
test('A claimable task shows the activity reward without claiming it was received', () => {
  const [window] = checkinWindow({ found: true, claimed: false, claimable: true, points: 200 })
  assert.match(window.name, /今日未签.*活动奖励 200/)
  assert.notEqual(window.usedNote, '已领取')
})
test('Confirmed official status displays the actual streak and reward', () => {
  const [window] = checkinWindow({ found: true, claimed: true, points: 200, streak: 3 })
  assert.match(window.name, /今日已签.*连续 3 天/)
  assert.equal(window.credit, 200)
  assert.equal(window.usedNote, '已领取')
})
test('A missing task produces no fabricated check-in window', () => {
  assert.equal(checkinWindow({ found: false }), undefined)
  assert.equal(checkinWindow(undefined), undefined)
})
