import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const bytes = name => readFile(new URL('../assets/' + name, import.meta.url))
test('资料包含相应设备状态与组合边界',async () => {
  const d=JSON.parse(await readFile(new URL('../data/inputs.json',import.meta.url),'utf8'))
  assert.notDeepEqual(await bytes(d.documents[0].file),await bytes(d.documents[1].file))
  assert.equal(d.clauses[0].rev.length,2)
  assert.notEqual(d.pen[0].boot,d.pen[2].boot)
  assert.equal(d.pen[0].stroke,d.pen[2].stroke)
  assert(d.handoff[0].at<d.display[1].at)
  assert.equal(d.display[1].kind,'sent')
})
