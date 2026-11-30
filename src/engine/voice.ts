/** 状态反应与环境氛围文案：确定性取句 + 12 步跳格去重（不消耗战斗 RNG）。 */

import { createHash } from 'node:crypto'
import { currentPressure } from './pressure.ts'

const BANKS: Record<string, string[]> = {
  low_san: [
    '你听见有人在背后叫你的名字，回头却什么都没有。',
    '镜面里的动作比你慢了半拍。',
    '你数了三遍台阶，每一遍的结果都不一样。',
    '你开始分不清刚才那句话是别人说的，还是自己想的。',
    '你的手在抖，但你不觉得害怕——这才是最麻烦的事。',
    '有人一直在耳骨内侧小声说话，你听不清内容。',
    '你怀疑自己刚才已经死过一次，只是没人告诉你。',
    '你在笔记本上写了几个字，再看时认不出自己的笔迹。',
    '你对着空气应了一声，然后停了一秒，像在等回答。',
    '你发现自己在笑，但想不起在笑什么。'
  ],
  low_hp: [
    '你摸了摸自己的手背，皮肤比刚才更白了一点，青黑色的血管格外清楚。',
    '伤口流出的血颜色发暗，冷得不像活人的体温。',
    '你花了一点时间才让呼吸回到原来的节奏，胸口像压着一块湿木板。',
    '每走一步，脚底都像踩在刚从井里捞上来的石头上。',
    '你的视线边缘总有一层擦不掉的灰影。',
    '身体里的冷意正在往骨缝里钻，连鬼烛的温度都烘不热。',
    '你已经撑不了几次正面碰撞了——驭鬼者死于硬拼从来不是意外。',
    '指尖开始发木，像是这具身体正在慢慢收回你的使用权。'
  ],
  high_recovery: [
    '体内的东西今天不太安分，皮肤下面偶尔有不属于你的脉搏跳动。',
    '你感觉到它在等你犯错——驭鬼者用一次能力，就离死近一步。',
    '后颈上像停着一只看不见的手，凉意顺着脊椎往下爬。',
    '你的影子在没有风的地方自己动了一下，随即恢复原状。',
    '呼吸间带出一点若有若无的尸臭，分不清来自周围还是你自己。',
    '红纸压不住的躁动在眼底翻涌，再动用几次灵异，死的大概是你。',
    '你发现自己看活人的眼神越来越冷，像在看一排可以替换的物件。',
    '体内的平衡正在倾斜，那种熟悉的复苏前兆又浮上来了。'
  ],
  low_loyalty: [
    '契约的另一端很安静，安静得像在旁观你什么时候死。',
    '你能感觉到那只鬼并不服从，只是暂时还没有找到反噬的缺口。',
    '指挥它的时候有一瞬间的滞涩，像在拉扯一根随时会断的旧绳。',
    '它在试探你的底线——下一次命令未必还会奏效。',
    '灵异之间的牵制松了一丝，你不得不分出一半精力防备身后。',
    '它没有立刻响应，而是先把周围的阴影对齐成了它的方向。'
  ],
  high_pressure: [
    '被某种东西盯上的感觉越来越强烈，像整栋建筑都在收紧。',
    '远处原本还能看见的出口轮廓，不知什么时候已经被灰雾吞没了。',
    '地面上多了一串湿冷的脚印，方向与你来时完全相反。',
    '空气黏稠得像深水，物理距离在这里已经失去了意义。',
    '周围死过人的痕迹正在变多——死的人越多，这片鬼域就越强。',
    '墙角的阴影比刚才往前挪了半寸，没有光源变化能解释这件事。',
    '手表上的秒针走两格退一格，时间在这里不再可靠。',
    '有什么东西刚刚从门外经过，没有脚步声，只有门缝暗了一瞬。'
  ],
  ambient_dark: [
    '感应灯要等你走到第三级台阶才亮，亮起来的时候总有一盏是坏的。',
    '走廊尽头比你记忆里多了一扇紧闭的门。',
    '空气里浮着淡淡的铁锈味和陈年纸灰的气息。',
    '墙皮剥落的地方露出暗红色的底子，像干涸很久的血迹。',
    '四周安静得过分，连你自己的脚步声听起来都像第三个人踩出来的。',
    '暗处待久了，会觉得黑暗本身是有厚度的——像水，能推开，也能灌进来。',
    '门框上留着几道深浅不一的抓痕，都是从里面往外挠的。',
    '角落里摆着一张没人坐的旧木凳，位置正对着门口。'
  ],
  ambient_lit: [
    '惨白的灯光照着空荡荡的地面，把你的影子拉得细长而扭曲。',
    '远处的日常景象像一块贴在创口上的纱布，正常得让人不安。',
    '灯管发出细微的电流声，每隔几秒就闪灭一瞬。',
    '能看清出口的方向，但越是看得见的地方，越不敢掉以轻心。',
    '风从破损的窗框灌进来，吹不散身上那层洗不掉的冷意。',
    '地面干净得反常，像是刚刚被人一遍遍擦拭过。'
  ]
}

const WINDOW = 12

function fnv1a(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

export function pickBankLine(
  state: Record<string, any>,
  bankName: string,
  salt = 0
): string {
  const bank = BANKS[bankName]
  if (!bank || !bank.length) return ''
  const seed = String(state.rng?.seed ?? 'ghost-domain')
  const shared = (state.shared ??= {})
  const step = Number((shared.voice_step = Number(shared.voice_step ?? 0) + 1))
  const history: Record<string, number> = (shared.voice_recent ??= {})

  const offset = fnv1a(`${seed}:${bankName}`)
  const base = (offset + step + salt) % bank.length

  let chosen = bank[base]!
  for (let hop = 0; hop <= 3; hop += 1) {
    const candidate = bank[(base + hop) % bank.length]!
    const lastStep = history[candidate]
    if (lastStep === undefined || step - lastStep >= WINDOW) {
      chosen = candidate
      break
    }
  }
  history[chosen] = step
  return chosen
}

export function stateReactionLine(state: Record<string, any>, profileId: string): string {
  const player = state.players?.[profileId] ?? {}
  const san = Number(player.san ?? 100)
  const maxSan = Math.max(1, Number(player.max_san ?? 100))
  const hp = Number(player.hp ?? 100)
  const maxHp = Math.max(1, Number(player.max_hp ?? 100))

  const owned = (state.ghost_units ?? []).filter(
    (unit: any) => unit.side === 'friendly' && unit.owner_profile_id === profileId && !unit.rebelled
  )
  const maxRecovery = owned.reduce((acc: number, unit: any) => Math.max(acc, Number(unit.recovery ?? 0)), 0)
  const minLoyalty = owned.reduce((acc: number, unit: any) => Math.min(acc, Number(unit.loyalty ?? 100)), 100)
  const pressure = currentPressure(state)

  if (san / maxSan < 0.45) return pickBankLine(state, 'low_san', 1)
  if (hp / maxHp < 0.45) return pickBankLine(state, 'low_hp', 2)
  if (maxRecovery >= 65) return pickBankLine(state, 'high_recovery', 3)
  if (owned.length > 0 && minLoyalty < 35) return pickBankLine(state, 'low_loyalty', 4)
  if (pressure >= 65) return pickBankLine(state, 'high_pressure', 5)

  const light = String(state.shared?.environment?.light ?? 'dark')
  return pickBankLine(state, light === 'lit' ? 'ambient_lit' : 'ambient_dark', 6)
}

/** 用副本确定性哈希从数组里挑一条（不修改 RNG counter）。 */
export function deterministicPick<T>(seed: string, key: string, list: T[]): T | undefined {
  if (!list.length) return undefined
  const idx = createHash('sha256').update(`${seed}::${key}`).digest().readUInt32BE(0) % list.length
  return list[idx]
}
