# 鬼域求生 · Karin 插件

《神秘复苏》同人题材的灵异文字 Roguelite，运行在 [Karin](https://github.com/KarinJS/Karin) 上的 QQ 机器人插件。

15 章主线 + 11 个可选副本，56 只鬼、39 件灵异物品、40 位人物。核心玩法是**找规律、破规律、赌死机**：盲目硬拼会被厉鬼复苏反噬。

## 环境要求

| 项 | 要求 |
|---|---|
| Node | ≥ 22.5（使用 `node:sqlite` 与 TS 类型剥离） |
| Karin | ≥ 1.15（实测 `node-karin@1.18.0`） |
| 运行模式 | `RUNTIME=tsx`（直接跑 `src/`，无需构建） |

## 安装

```bash
# 1) 放进 Karin 的插件目录（目录名必须以 karin-plugin- 开头）
cd <karin根目录>/plugins
git clone git@github.com:wuhen007/karin-plugin-ghost-domain.git
cd karin-plugin-ghost-domain
npm install

# 2) 内容包已随仓库提供；只有修改 content/canon 后才需要重新生成
# npm run content:build

# 3) 回到 Karin 根目录，确认 .env 里 RUNTIME=tsx
cd ../../..
NODE_OPTIONS="--import tsx" node index.mjs
```

启动日志出现下面两行即接入成功：

```
plugin: 1
command: 1
```

私聊或群里发送 `/鬼域 帮助` 开始。

## 指令

| 指令 | 说明 |
|---|---|
| `/鬼域 开始` | 建立档案并随机获得初始驭鬼（仅一次） |
| `/鬼域 章节` | 15 章主线进度 + 11 个可选副本 |
| `/鬼域 委托` | 查看难度解锁与魂晶 |
| `/鬼域 开局 <章节> [单人\|团队] [普通\|困难]` | 开一局；私聊默认单人 |
| `/鬼域 前进 / 调查 / 交谈 / 选择` | 探索与剧情分支 |
| `/鬼域 抉择 <序号|强攻>` | 应对突发异象与灵异规律遭遇；生路依赖现场线索，陷阱会致命 |
| `/鬼域 观察 / 指挥 / 使用 / 捕获 / 护主 / 跳过` | 战斗操作 |
| `/鬼域 死机 <鬼名>` | 复苏 ≥70 且存在规则冲突时，赌一次厉鬼死机 |
| `/鬼域 撤退 / 撤离 / 放弃` | 结束本局 |
| `/鬼域 存档 / 状态 / 背包 / 图鉴` | 查询 |
| `/鬼域 加入 / 出战 / 准备 / 开始任务 / 离队` | 团队大厅（仅群聊） |
| `/鬼域 管理 状态\|列表\|重载\|强退\|清理` | 管理员 |

管理权限来源：Karin 主人/机器人管理员、配置里的 `admin.users` / `admin.groups`、群主或群管理。

## 配置

`config/config.json`：

```json
{
  "render": { "maxButtons": 5, "buttonsPerRow": 3, "keyboard": "auto" },
  "game": { "maxGhostSlots": 2 },
  "content": { "strict": true, "activePacks": [] },
  "admin": { "users": [], "groups": [], "allowGroupOwner": true }
}
```

- `render.keyboard`：`auto` 仅 QQ 官方挂键盘，`on` 强制、`off` 关闭；OneBot 系自动降级为文本提示。
- `game.maxGhostSlots`：初始驭鬼槽位，后续可通过奖励扩容。
- `admin.users`：允许执行管理指令的 QQ 号。

配置在启动时读取，改完需重启 Karin。

## 内容数据

正典数据在 `content/canon/`（188 条），`content/packs/` 是生成产物，已随仓库提交：

```bash
npm run content:build     # 重建 25 个章节包（seven_school 为手写基线，不参与生成）
npm run content:check     # 只比对不写盘，有差异退出码 1
npm run content:catalog   # 生成 docs/正典清单.md（本地查看，不提交）
```

生成器幂等：内容未变时不会写盘；引用缺失（`item_ref` / `rule_ref`）会直接报错。

## 目录

```
src/
├── apps/ghost.ts        # /鬼域 入口（唯一依赖 node-karin 的文件）
├── core/                # identity / platform / router / render / config / game
├── content/registry.ts  # 内容包加载与校验
├── engine/              # battle / puzzle / variant / pressure / voice
│                        # story / rules / campaign / progression / recovery / daily
│                        # ghost-control / party / randomness
├── modes/               # solo-run / party-run
├── handlers/commands.ts # 玩家指令 + 管理指令
└── storage/repository.ts# SQLite 存档（node:sqlite，零原生依赖）
content/canon/           # 正典数据（唯一事实源）
content/packs/           # 全量章节包（随仓库提交，可由 content:build 重建）
scripts/                 # 内容构建 / 清单导出
```

## 架构与玩法流程

入口与运行时按职责拆分：

- `src/apps/ghost.ts` 是唯一 Karin 适配入口；它把收到的消息映射成统一身份，交给 `src/core/router.ts` 与 `src/handlers/commands.ts`，再将回复渲染成文本/按钮。
- `src/content/registry.ts` 按副本包固定版本加载数据，校验实体引用、谜题规格与谜题/异象所需道具；Run 创建后固定 `pack_id` 和版本，不受后续内容重载影响。
- `src/modes/solo-run.ts`、`src/modes/party-run.ts` 编排单人/团队流程；团队共享地点、线索和遭遇，轮到的探索者负责当前遭遇抉择。
- `src/engine/puzzle.ts` 结算陷阱、中性规避、生路和强攻；`src/engine/variant.ts` 抽取本局实况、合并谜题覆写并处理异象卡；`src/engine/pressure.ts` 管理鬼域压力，`src/engine/voice.ts` 提供确定性状态/环境文案。
- `src/storage/repository.ts` 负责 SQLite Run、成员、幂等动作及档案事务；结算仍通过既有 campaign/progression 逻辑执行。

典型遭遇流程：

1. 开局时按权重抽取一个副本变体，将简介、压力增量、地点线索、敌方行为/谜题覆写固定进本局状态。
2. 调查地点会逐条取得地点线索，并推进当前主位厉鬼的专属规律线索；线索按实体归属计数，不会跨鬼借用。
3. 前进进入谜题遭遇后，玩家可选择陷阱（确定性死亡）、生路（验证该鬼线索与所需道具）、中性规避（增加压力并退回前一地点，可调查后再次进入），或强攻回到回合制战斗。
4. 未进入遭遇的地点可能触发一张突发异象卡；选择可消耗/获得道具、改变 SAN/HP/压力或给予线索。单人中致命 HP 代价会结束本局；团队中只标记该成员死亡，队伍仍可继续。
5. 世界压力达到 100 会触发鬼域失控；完成目标后撤离才会按原结算规则解锁章节并保存捕获。

## 内容数据契约

`content/canon/` 是玩法数据唯一事实源，`content/packs/` 是打包生成物。变体与情境卡的结构为：

- `variants[]` 是平铺的加权记录：`id`、`name`、`weight`、`intro`、可选 `flag`、`pressure_delta`、`node_clues`、`enemy_behavior_overrides`、`puzzle_overrides`。
- `puzzle_overrides` 以鬼 ID 为键，只覆写当前谜题中的 `text`、`traps`、`neutral` 或 `exits`；未提供的字段沿用该鬼的基础谜题。
- `situations[]` 包含 `id`、`title`、`text[]` 和 `options[]`；选项可设置 `san_delta`、`hp_delta`、`pressure_delta`、`grant_clue`、`item_cost`、`item_gain`。没有 `location_ref` / `node_ref` 的卡按其在内容中的顺序，在首个没有遭遇阻挡的可探索地点触发。
- 谜题选项分为 `traps[]`、`neutral[]`、`exits[]`。每条生路的 `need_clues` 按目标鬼的专属线索校验，`items[]` 中的道具须存在于该章节包。

修改正典或引擎后运行：

```bash
npm run content:build     # 重新生成章节包
npm run content:check     # 确认章节包与正典一致
npm run typecheck         # TypeScript 检查
npm test                  # 插件入口与玩法回归测试
npm run build             # 生产构建
```

## 已知限制

- QQ 官方键盘需要真实机器人资质验证，OneBot 系只有文本按钮提示。
- 章节包由 `content/canon` 生成，直接改 `content/packs` 里的 JSON 会在下次 `content:build` 时被覆盖。
- 存档为本地 SQLite，换机器需自行迁移 `data/campaign.sqlite3`。

## License

MIT
