import snapshot from "./generatedMayhem.json";
import { HAIDOU_AUGMENT_STATS } from "./generatedHaidou";
import { MAYHEM_AUGMENT_DESCS } from "./mayhemAugmentDescs";
import type { AugmentMeta, ChampionMeta } from "@/types/domain";
import { GENERATED_AUGMENTS_DB } from "@/data/generatedAugments";
import { GENERATED_CHAMPIONS_META } from "@/data/generatedChampions";
import { GENERATED_ITEMS_DB } from "@/data/generatedItems";
import { GENERATED_RUNES_DB } from "@/data/generatedRunes";
import { ITEM_DISPLAY_OVERRIDES } from "@/data/itemOverrides";

export const STATIC_KNOWLEDGE_META = {
  patch: gameDataSeed()?.patch ?? "16.24 (静态离线快照)",
  source: "Data Dragon 16.24.1 · OP.GG 16.24 排位统计 · 阿伦海斗 16.24",
  regionNote: "通用技能/装备/平衡修正静态资料；国服实机实时胜率需实机或授权数据源。",
  updatedAt: gameDataSeed()?.generatedAt?.slice(0, 10) ?? "2026-12-12",
};

export const CN_REGIONS = [
  { id: "HN1", name: "艾欧尼亚", group: "电信" },
  { id: "HN2", name: "祖安", group: "电信" },
  { id: "HN3", name: "诺克萨斯", group: "电信" },
  { id: "HN4", name: "班德尔城", group: "电信" },
  { id: "HN5", name: "皮尔特沃夫", group: "电信" },
  { id: "HN6", name: "战争学院", group: "电信" },
  { id: "HN7", name: "巨神峰", group: "电信" },
  { id: "HN8", name: "雷瑟守备", group: "电信" },
  { id: "HN10", name: "黑色玫瑰", group: "电信" },
  { id: "HN11", name: "暗影岛", group: "电信" },
  { id: "HN12", name: "钢铁烈阳", group: "电信" },
  { id: "HN14", name: "均衡教派", group: "电信" },
  { id: "HN15", name: "影流", group: "电信" },
  { id: "HN17", name: "水晶之痕", group: "电信" },
  { id: "HN18", name: "征服之海", group: "电信" },
  { id: "HN19", name: "卡拉曼达", group: "电信" },
  { id: "WT1", name: "比尔吉沃特", group: "网通" },
  { id: "WT2", name: "德玛西亚", group: "网通" },
  { id: "WT3", name: "弗雷尔卓德", group: "网通" },
  { id: "WT4", name: "无畏先锋", group: "网通" },
  { id: "WT6", name: "扭曲丛林", group: "网通" },
  { id: "EDU1", name: "教育网专区", group: "教育" },
  { id: "BGP1", name: "峡谷之巅", group: "跨区" },
  { id: "BGP2", name: "男爵领域", group: "全网络" },
] as const;

export const CURATED_CHAMPIONS_DB: ChampionMeta[] = [
  {
    id: 103,
    key: "Ahri",
    name: "阿狸",
    title: "九尾妖狐",
    tier: "T1",
    roles: ["MID"],
    archetype: "mage",
    damageType: "AP",
    aramModifier: { damageDealtPct: 100, damageTakenPct: 100 },
    spells: [
      {"slot":"P","name":"摄魂夺魄","summary":"在击杀9个小兵或野怪后，阿狸会治疗自身。在参与击杀一名敌方英雄后，阿狸会以一个更高的治疗效果来治疗自身。"},
      {"slot":"Q","name":"欺诈宝珠","summary":"阿狸放出并收回她的宝珠，在放出时会沿途对敌人造成魔法伤害，在收回时则会沿途对敌人造成真实伤害。"},
      {"slot":"W","name":"妖异狐火","summary":"阿狸获得短暂的爆发性移动速度加成，并放出三团狐火，锁定附近的敌人进行攻击。"},
      {"slot":"E","name":"魅惑妖术","summary":"阿狸献出红唇热吻，对命中的第一个敌人造成伤害并将目标魅惑，并且立刻终止目标的移动技能并使目标无恶意地走向她。"},
      {"slot":"R","name":"灵魄突袭","summary":"阿狸向前猛冲，并放出元气弹，对周围的数个敌人造成伤害。灵魄突袭在进入冷却阶段以前最多可被施放三次，并在参与击杀敌方英雄后获得额外的再次施放次数。"},
    ],
    recommendedRunes: {
          "primaryTree": "主宰",
          "keystone": "电刑",
          "subRunes": [
                "血之滋味",
                "可怖纪念品",
                "终极猎人"
          ],
          "secondaryTree": "巫术",
          "secondaryRunes": [
                "超然",
                "法力流系带"
          ],
          "shards": [
                "攻速",
                "适应之力",
                "成长生命"
          ]
    },
    recommendedBuilds: {
          "starter": [
                "多兰之戒",
                "生命药水 x2"
          ],
          "core": [
                "残疫",
                "影焰",
                "中娅沙漏"
          ],
          "situational": [
                "法师之靴",
                "巫妖之祸",
                "黯炎火炬"
          ],
          "skillOrder": "主Q副W，有R点R"
    },
    counters: ["拉克丝","梅尔","佐伊"],
    synergies: ["布里茨","纳亚菲利","泽丽"],
    patchNotes: "近期版本保持 100%/100% 大乱斗平衡基准，重点依赖 R 充能与游走节奏。",
    skins: [
      { id: "103001", name: "灵魂莲华 阿狸", series: "灵魂莲华", rarity: "传说" },
      { id: "103002", name: "星之守护者 阿狸", series: "星之守护者", rarity: "传说" },
      { id: "103003", name: "K/DA ALL OUT 阿狸", series: "K/DA", rarity: "史诗" },
    ],
  },
  {
    id: 64,
    key: "LeeSin",
    name: "盲僧",
    title: "李青",
    tier: "T1",
    roles: ["JUNGLE"],
    archetype: "fighter",
    damageType: "AD",
    aramModifier: { damageDealtPct: 105, damageTakenPct: 95, healingPct: 110, shieldPct: 110 },
    spells: [
      {"slot":"P","name":"疾风骤雨","summary":"在李青使用一次技能后，他的下两次攻击会获得攻速加成，且回复能量。"},
      {"slot":"Q","name":"天音波/回音击","summary":"天音波：李青发出刺耳的声波定位敌人，对首个敌人造成物理伤害。如果天音波击中敌人，李青在接下来3秒可施放回音击。回音击：李青冲向被天音波击中的敌人，造成基于该目标已损失生命值的物理伤害。"},
      {"slot":"W","name":"金钟罩/铁布衫","summary":"金钟罩：李青冲向目标友军，为他自身提供护盾值。如果该友军是一名英雄，则也会获得护盾值。在使用【金钟罩】后，李青可以施放【铁布衫】。铁布衫：李青艰苦卓绝的训练让他能在战斗中激发潜能。李青获得全能吸血。"},
      {"slot":"E","name":"天雷破/摧筋断骨","summary":"天雷破：李青猛击地面，施放冲击波，造成魔法伤害并使命中的敌方单位显形。如果天雷破命中了一名敌人，那么李青可以施放【摧筋断骨】。摧筋断骨：李青致残被天雷破给伤害到的敌人，减少其移动速度。持续期间受影响单位的移动速度会逐渐恢复正常。"},
      {"slot":"R","name":"猛龙摆尾","summary":"李青用强力的回旋踢击退敌方英雄，对目标以及被目标撞到的任何敌人造成物理伤害。 被目标撞到的敌人会被短暂击飞。这项技艺是春哥教他的，不过李青不能将玩家的英雄踢到地图外面去。"},
    ],
    recommendedRunes: {
          "primaryTree": "精密",
          "keystone": "征服者",
          "subRunes": [
                "凯旋",
                "传说：欢欣",
                "恩赐解脱"
          ],
          "secondaryTree": "启迪",
          "secondaryRunes": [
                "神奇之鞋",
                "星界洞悉"
          ],
          "shards": [
                "攻速",
                "适应之力",
                "成长生命"
          ]
    },
    recommendedBuilds: {
          "starter": [
                "焰爪猫幼崽",
                "生命药水"
          ],
          "core": [
                "星蚀",
                "黑色切割者",
                "死亡之舞"
          ],
          "situational": [
                "水银之靴",
                "守护天使",
                "玛莫提乌斯之噬"
          ],
          "skillOrder": "主Q副W，有R点R"
    },
    counters: ["艾翁","亚恒","拉莫斯"],
    synergies: ["普朗克","崔斯特","泽丽"],
    patchNotes: "大乱斗享受 105% 伤害与 95% 承伤加成，摸眼开团后容错提升。",
    skins: [
      { id: "64001", name: "龙的传人 李青", series: "龙年限定", rarity: "限定" },
      { id: "64002", name: "神拳 李青", series: "神拳", rarity: "传说" },
      { id: "64003", name: "天龙之子 李青", series: "天龙之子", rarity: "限定" },
    ],
  },
  {
    id: 145,
    key: "Kaisa",
    name: "卡莎",
    title: "虚空之女",
    tier: "T2",
    roles: ["ADC"],
    archetype: "marksman",
    damageType: "MIXED",
    aramModifier: { damageDealtPct: 100, damageTakenPct: 95 },
    spells: [
      {"slot":"P","name":"体表活肤","summary":"卡莎的普通攻击会叠加电浆，造成不断提升的额外魔法伤害。友军的定身效果也可以帮忙叠加电浆。此外，卡莎可通过购买装备来升级她的基础技能，让它们拥有更多强大的属性。"},
      {"slot":"Q","name":"艾卡西亚暴雨","summary":"卡莎发射一大堆弹体来搜寻附近的目标。活体武器：这个技能得到升级，可发射更多弹体。"},
      {"slot":"W","name":"虚空索敌","summary":"卡莎发射一束长程弹体，并用她的被动来标记敌人。活体武器：这个技能得到升级，可施加更多被动标记并在命中英雄时减少冷却时间。"},
      {"slot":"E","name":"极限超载","summary":"卡莎暂时提升移动速度，随后提升攻击速度。活体武器：这个技能得到升级，可短暂提供隐形效果。"},
      {"slot":"R","name":"猎手本能","summary":"卡莎突进到一个敌方英雄身边。"},
    ],
    recommendedRunes: {
          "primaryTree": "精密",
          "keystone": "致命节奏",
          "subRunes": [
                "气定神闲",
                "传说：血统",
                "恩赐解脱"
          ],
          "secondaryTree": "启迪",
          "secondaryRunes": [
                "神奇之鞋",
                "饼干配送"
          ],
          "shards": [
                "攻速",
                "适应之力",
                "成长生命"
          ]
    },
    recommendedBuilds: {
          "starter": [
                "多兰之弓",
                "生命药水 x2"
          ],
          "core": [
                "海妖杀手",
                "鬼索的狂暴之刃",
                "界弓"
          ],
          "situational": [
                "狂战士胫甲",
                "中娅沙漏",
                "纳什之牙"
          ],
          "skillOrder": "主Q副E，有R点R"
    },
    counters: ["斯维因","芸阿娜","维克托"],
    synergies: ["普朗克","妮蔻","布里茨"],
    patchNotes: "海妖+羊刀双修路线稳定，搭配硬辅极易在 2 级抢线击杀。",
    skins: [
      { id: "145001", name: "IG 卡莎", series: "冠军皮肤", rarity: "限定" },
      { id: "145002", name: "星之守护者 卡莎", series: "星之守护者", rarity: "传说" },
    ],
  },
  {
    id: 412,
    key: "Thresh",
    name: "锤石",
    title: "魂锁典狱长",
    tier: "T1",
    roles: ["SUPPORT"],
    archetype: "support",
    damageType: "MIXED",
    aramModifier: { damageDealtPct: 100, damageTakenPct: 100 },
    spells: [
      {"slot":"P","name":"地狱诅咒","summary":"锤石可以收割那些死在他身边的敌人们的灵魂，从而为他提供护甲和法术强度。"},
      {"slot":"Q","name":"死亡判决","summary":"在激活时，锤石会绑住一名敌方目标，并将该目标拉向锤石。再次激活此技能，会将锤石拉向该目标。"},
      {"slot":"W","name":"魂引之灯","summary":"锤石扔出一个灯笼来为周围友军武装一层抵挡伤害的护盾。友军可以通过点击灯笼来冲到锤石身边。"},
      {"slot":"E","name":"厄运钟摆","summary":"锤石会提升攻击伤害，攻击的间歇期越久伤害值越高。在激活此技能时，锤石会挥舞他的锁链，将命中的所有敌人带向锁链挥舞的方向。"},
      {"slot":"R","name":"幽冥监牢","summary":"构建一座监牢，其墙壁在被敌方单位打破时对该敌方单位造成伤害和减速效果。"},
    ],
    recommendedRunes: {
          "primaryTree": "坚决",
          "keystone": "余震",
          "subRunes": [
                "生命源泉",
                "骸骨镀层",
                "坚定"
          ],
          "secondaryTree": "启迪",
          "secondaryRunes": [
                "饼干配送",
                "星界洞悉"
          ],
          "shards": [
                "适应之力",
                "适应之力",
                "成长生命"
          ]
    },
    recommendedBuilds: {
          "starter": [
                "生命药水 x2"
          ],
          "core": [
                "钢铁烈阳之匣",
                "骑士之誓",
                "基克的聚合"
          ],
          "situational": [
                "轻灵之靴",
                "米凯尔的祝福",
                "班德尔音管"
          ],
          "skillOrder": "主Q副E，有R点R"
    },
    counters: ["茂凯","婕拉","洛"],
    synergies: ["艾瑞莉娅","金克丝","普朗克"],
    patchNotes: "经典全能功能辅助，灯笼救援与 E 打断决定了团战上限。",
    skins: [
      { id: "412001", name: "灵魂莲华 锤石", series: "灵魂莲华", rarity: "传说" },
      { id: "412002", name: "FPX 锤石", series: "冠军皮肤", rarity: "限定" },
    ],
  },
  {
    id: 122,
    key: "Darius",
    name: "德莱厄斯",
    title: "诺克萨斯之手",
    tier: "T2",
    roles: ["TOP"],
    archetype: "fighter",
    damageType: "AD",
    aramModifier: { damageDealtPct: 100, damageTakenPct: 95, healingPct: 110 },
    spells: [
      {"slot":"P","name":"出血","summary":"德莱厄斯的攻击和伤害技能会导致敌人流血，在5秒里持续造成物理伤害，最多叠加5次。在他的目标达到最大层数后，德莱厄斯会进入激怒状态并获得巨额攻击力。"},
      {"slot":"Q","name":"大杀四方","summary":"德莱厄斯蓄力然后将他的斧头挥舞成一个大圈。被斧刃击中的敌人会比被斧柄击中的敌人受到更多伤害。德莱厄斯会基于被斧刃击中的敌方英雄或大型野怪的数量来获得治疗效果。"},
      {"slot":"W","name":"致残打击","summary":"德莱厄斯的下一次攻击会打向敌人的大动脉。在目标流血不止的同时，目标的移动速度也会被减缓。"},
      {"slot":"E","name":"无情铁手","summary":"德莱厄斯磨利他的巨斧，被动地让他的物理伤害无视目标一部分护甲。在主动施放时，德莱厄斯会用斧头上的钩子横扫他的敌人，并将他们拉到德莱厄斯身边。"},
      {"slot":"R","name":"诺克萨斯断头台","summary":"德莱厄斯跃向目标英雄并进行致命打击，造成真实伤害。目标身上的每层出血效果都会提升这个技能的伤害。如果诺克萨斯断头台完成了一次击杀，那么它的冷却时间会暂时被重置。"},
    ],
    recommendedRunes: {
          "primaryTree": "精密",
          "keystone": "征服者",
          "subRunes": [
                "凯旋",
                "传说：欢欣",
                "坚毅不倒"
          ],
          "secondaryTree": "巫术",
          "secondaryRunes": [
                "公理秘术",
                "迅捷"
          ],
          "shards": [
                "攻速",
                "适应之力",
                "成长生命"
          ]
    },
    recommendedBuilds: {
          "starter": [
                "多兰之刃",
                "生命药水"
          ],
          "core": [
                "幽梦之灵",
                "亡者的板甲",
                "死亡之舞"
          ],
          "situational": [
                "铁板靴",
                "斯特拉克的挑战护手",
                "挺进破坏者"
          ],
          "skillOrder": "主Q副E，有R点R"
    },
    counters: ["蒙多医生","亚恒","菲奥娜"],
    synergies: ["纳亚菲利","泽丽","阿卡丽"],
    patchNotes: "携带疾跑配合挺进破坏者补足腿短问题，血怒团战收割极强。",
    skins: [
      { id: "122001", name: "灌篮高手 德莱厄斯", series: "灌篮高手", rarity: "传说" },
      { id: "122002", name: "神王 德莱厄斯", series: "神王", rarity: "传说" },
    ],
  },
  {
    id: 222,
    key: "Jinx",
    name: "金克丝",
    title: "暴走萝莉",
    tier: "T1",
    roles: ["ADC"],
    archetype: "marksman",
    damageType: "AD",
    aramModifier: { damageDealtPct: 95, damageTakenPct: 105 },
    spells: [
      {"slot":"P","name":"罪恶快感","summary":"金克丝每当参与击杀或摧毁一名英雄、一个史诗级野怪或一座建筑物后，她的移动速度和攻击速度就会得到显著提升。"},
      {"slot":"Q","name":"枪炮交响曲！","summary":"金克丝可以通过切换武器来改变普通攻击的方式。在用她的轻机枪“砰砰”攻击时，她的攻击速度会提升。在用她的火箭发射器“鱼骨头”攻击时，她的普通攻击会造成范围伤害，攻击距离提升，但会消耗法力值并且攻击得更慢。"},
      {"slot":"W","name":"震荡电磁波！","summary":"金克丝使用她的震荡手枪“电磁器”来发射震荡波，让被命中的第一个敌人暴露在己方视野中（可使隐形英雄现形），并对其造成伤害和减速效果。"},
      {"slot":"E","name":"嚼火者手雷！","summary":"金克丝扔出一串陷阱手雷。手雷会在5秒后爆炸，让敌人着火。嚼火者手雷将会袭击路过的敌方英雄，并将他们束缚在原地。"},
      {"slot":"R","name":"超究极死神飞弹！","summary":"金克丝发射一枚能够跨越整个地图的飞弹，并且飞行的时间越长，伤害值越高。飞弹会在命中一名敌方英雄后爆炸，对目标和目标附近的敌人造成伤害，且目标的生命值越低，所受的伤害值越高。"},
    ],
    recommendedRunes: {
          "primaryTree": "精密",
          "keystone": "致命节奏",
          "subRunes": [
                "气定神闲",
                "传说：血统",
                "砍倒"
          ],
          "secondaryTree": "启迪",
          "secondaryRunes": [
                "三重补药",
                "返现"
          ],
          "shards": [
                "攻速",
                "适应之力",
                "固定生命"
          ]
    },
    recommendedBuilds: {
          "starter": [
                "多兰之弓",
                "生命药水 x2"
          ],
          "core": [
                "海克斯镜片 C44",
                "卢安娜的飓风",
                "无尽之刃"
          ],
          "situational": [
                "狂战士胫甲",
                "多米尼克领主的致意",
                "幻影之舞"
          ],
          "skillOrder": "主Q副W，有R点R"
    },
    counters: ["崔丝塔娜","泽丽","厄运小姐"],
    synergies: ["布里茨","锤石","崔斯特"],
    patchNotes: "大乱斗受 95% 输出与 105% 承伤限制，但罪恶快感一旦启动依然具备清场能力。",
    skins: [
      { id: "222001", name: "星之守护者 金克丝", series: "星之守护者", rarity: "传说" },
      { id: "222002", name: "双城之战 金克丝", series: "双城之战", rarity: "限定" },
    ],
  },
  {
    id: 777,
    key: "Yone",
    name: "永恩",
    title: "封魔剑魂",
    tier: "T3",
    roles: ["TOP","MID"],
    archetype: "assassin",
    damageType: "MIXED",
    aramModifier: { damageDealtPct: 103, damageTakenPct: 97 },
    spells: [
      {"slot":"P","name":"狩人之道","summary":"永恩每第二次攻击造成魔法伤害。此外，他的暴击几率提升。"},
      {"slot":"Q","name":"错玉切","summary":"向前出剑，呈直线造成伤害。在命中时，错玉切会获得一层旋风烈斩效果，持续数秒。在2层时，错玉切会使永恩向前冲刺并带着一阵能够击飞敌人的旋风。"},
      {"slot":"W","name":"凛神斩","summary":"向前顺劈，对锥形范围内的所有敌人造成伤害。为永恩提供一个护盾，护盾生命值会基于被顺劈到的敌方英雄的数量而得到提升。凛神斩的冷却时间和施放时间可通过攻击速度来缩短。"},
      {"slot":"E","name":"破障之锋","summary":"永恩的灵体离开他的身体，并获得移动速度。当这个技能结束时，永恩的灵体会被强制返回他的身体，并且他会再次造成伤害，伤害值相当于一部分他在灵体形态中造成的伤害。"},
      {"slot":"R","name":"封尘绝念斩","summary":"永恩沿直线进行斩击，闪烁至最后一名敌方英雄身后，并将命中的所有敌人拉向他。"},
    ],
    recommendedRunes: {
          "primaryTree": "精密",
          "keystone": "致命节奏",
          "subRunes": [
                "吸收生命力",
                "传说：欢欣",
                "坚毅不倒"
          ],
          "secondaryTree": "坚决",
          "secondaryRunes": [
                "复苏之风",
                "过度生长"
          ],
          "shards": [
                "攻速",
                "适应之力",
                "成长生命"
          ]
    },
    recommendedBuilds: {
          "starter": [
                "多兰之弓",
                "生命药水 x2"
          ],
          "core": [
                "破败王者之刃",
                "不朽盾弓",
                "无尽之刃"
          ],
          "situational": [
                "狂战士胫甲",
                "凡性的提醒",
                "死亡之舞"
          ],
          "skillOrder": "主Q副E，有R点R"
    },
    counters: ["提莫","卡蜜尔","古拉加斯"],
    synergies: ["乐芙兰","锤石","孙悟空"],
    patchNotes: "破败接盾弓提供高额中后期团战容错。",
    skins: [
      { id: "777001", name: "灵魂莲华 永恩", series: "灵魂莲华", rarity: "史诗" },
      { id: "777002", name: "心之钢 永恩", series: "心之钢", rarity: "限定" },
    ],
  },
  {
    id: 117,
    key: "Lulu",
    name: "璐璐",
    title: "仙灵女巫",
    tier: "T2",
    roles: ["SUPPORT"],
    archetype: "support",
    damageType: "AP",
    aramModifier: { damageDealtPct: 95, damageTakenPct: 105, shieldPct: 95 },
    spells: [
      {"slot":"P","name":"皮克斯，仙灵伙伴","summary":"每当皮克斯正在跟随的英雄进行攻击时，皮克斯就会发射魔法飞弹。这些飞弹会自动寻敌，但也会被其它单位所拦截。"},
      {"slot":"Q","name":"闪耀长枪","summary":"璐璐和皮克斯各自发射一个穿刺飞弹，对命中的所有敌人造成伤害和重度减速效果。"},
      {"slot":"W","name":"奇思妙想","summary":"如果对友军施放，会暂时增加目标友军的攻击速度和移动速度。如果对敌人施放，会将一名敌方英雄变成可爱的动物，使其无法攻击或施法。"},
      {"slot":"E","name":"帮忙，皮克斯！","summary":"如果对友军施放，会命令皮克斯跳到一名友军身上进行保护，之后会跟随并协助目标（而不是璐璐）进行攻击。如果对敌人施放，皮克斯会跳到敌人身上造成伤害，之后会跟随并提供目标的视野。"},
      {"slot":"R","name":"狂野生长","summary":"璐璐让她的友军变大，击飞目标附近的敌人，同时为她的友军提供大量生命值加成。接下来的数秒内，该友军会获得一个减少附近敌人速度的光环。"},
    ],
    recommendedRunes: {
          "primaryTree": "巫术",
          "keystone": "召唤：艾黎",
          "subRunes": [
                "法力流系带",
                "超然",
                "焦灼"
          ],
          "secondaryTree": "坚决",
          "secondaryRunes": [
                "复苏",
                "骸骨镀层"
          ],
          "shards": [
                "技能急速",
                "适应之力",
                "成长生命"
          ]
    },
    recommendedBuilds: {
          "starter": [
                "生命药水 x2"
          ],
          "core": [
                "炽热香炉",
                "米凯尔的祝福",
                "月石再生器"
          ],
          "situational": [
                "明朗之靴",
                "舒瑞娅的战歌",
                "骑士之誓"
          ],
          "skillOrder": "主E副W，有R点R"
    },
    counters: ["茂凯","彗","芮尔"],
    synergies: ["克格莫","墨菲特","泽丽"],
    patchNotes: "标准大核保护辅助，W 变羊对切入刺客克制显著。",
    skins: [
      { id: "117001", name: "太空律动 璐璐", series: "太空律动", rarity: "史诗" },
      { id: "117002", name: "咖啡甜心 璐璐", series: "咖啡甜心", rarity: "史诗" },
    ],
  },
];

import { gameDataSeed } from "./gameDataPackage";

const BUNDLED_CHAMPIONS: ChampionMeta[] = [
  ...CURATED_CHAMPIONS_DB,
  ...GENERATED_CHAMPIONS_META,
];

/** 优先使用外部数据包（已在入口校验过摘要与条目数），否则用内置数据 */
export const CHAMPIONS_DB: ChampionMeta[] =
  (gameDataSeed()?.champions as ChampionMeta[] | undefined) ?? BUNDLED_CHAMPIONS;

export type ItemTier = "基础" | "进阶" | "传说" | "鞋类" | "消耗品" | "打野" | "对线";

/** 装备资料库分类：经典（召唤师峡谷）/ 大乱斗（含海克斯大乱斗）/ 斗魂（斗魂竞技场） */
export type ItemMode = "classic" | "aram" | "arena";
export const ITEM_MODE_ORDER: ItemMode[] = ["classic", "aram", "arena"];
export const ITEM_MODE_LABELS: Record<ItemMode, string> = {
  classic: "经典",
  aram: "大乱斗",
  arena: "斗魂",
};

export const ITEM_TIER_ORDER: ItemTier[] = ["传说", "进阶", "基础", "鞋类", "打野", "对线", "消耗品"];

export interface ItemMeta {
  id: number;
  name: string;
  tier: ItemTier;
  /** 这件装备属于哪些资料库分类；外部数据包缺省时按经典处理 */
  modes?: ItemMode[];
  gold: number;
  sellGold: number;
  tags: string[];
  stats: string;
  buildsFrom: number[];
  buildsInto: number[];
  plaintext: string;
  description: string;
  /** 人工撰写的实战注解；未收录的装备为空串 */
  note: string;
}

/** 少量人工注解，其余装备完全来自 Data Dragon 正式数据 */
const CURATED_ITEM_NOTES: Record<number, string> = {
  3078: "高频技能穿插普攻的战士核心，咒刃触发依赖技能节奏。",
  6655: "清线与远程消耗核心，法力值与技能急速双补。",
  3031: "传统暴击流 ADC 的输出质变件，需配合暴击率堆叠。",
  3157: "应对强开与爆发的保命装，凝滞可换取队友跟上时间。",
  3190: "性价比极高的团战群盾，适合先手开团的辅助。",
  6692: "两击触发百分比伤害与护盾，短 CD 换血强势。",
};

const BUNDLED_ITEMS: ItemMeta[] = GENERATED_ITEMS_DB.map((item) => ({
  id: item.id,
  name: ITEM_DISPLAY_OVERRIDES[item.id] ?? item.name,
  tier: item.tier,
  modes: item.modes,
  gold: item.gold,
  sellGold: item.sellGold,
  tags: item.tags,
  stats: item.stats,
  buildsFrom: item.from,
  buildsInto: item.into,
  plaintext: item.plaintext,
  description: item.description,
  note: CURATED_ITEM_NOTES[item.id] ?? "",
}));

export const ITEMS_DB: ItemMeta[] =
  (gameDataSeed()?.items as ItemMeta[] | undefined) ?? BUNDLED_ITEMS;

const ITEM_BY_ID = new Map<number, ItemMeta>(ITEMS_DB.map((item) => [item.id, item]));
const itemModesOf = (item: ItemMeta): ItemMode[] => item.modes ?? ["classic"];

export function getItemMeta(itemId: number): ItemMeta | undefined {
  return ITEM_BY_ID.get(itemId);
}

/** 某件装备属于哪些资料库分类（供图鉴筛选；缺省按经典） */
export function getItemModes(item: ItemMeta): ItemMode[] {
  return item.modes ?? ["classic"];
}

/** 把合成配件 ID 列表渲染成名称列表（用于合成路径展示） */
export function resolveItemNames(itemIds: number[]): string[] {
  return itemIds.map((id) => ITEM_BY_ID.get(id)?.name ?? `装备 #${id}`);
}

/**
 * 装备名 → id：数据里的推荐出装写的是中文名，写装备方案要 id。
 * 同一件装备在三种资料库里可能有不同版本的 ID（如无尽之刃 3031 / 773031），
 * 名称解析一律优先经典（峡谷）版本，避免影响原有出装/跟进逻辑。
 */
const ITEM_ID_BY_NAME = new Map<string, number>();
for (const item of ITEMS_DB) {
  if (!itemModesOf(item).includes("classic")) ITEM_ID_BY_NAME.set(item.name, item.id);
}
for (const item of ITEMS_DB) {
  if (itemModesOf(item).includes("classic")) ITEM_ID_BY_NAME.set(item.name, item.id);
}

/** 按中文名解析装备 id；解析不到的返回 null，由调用方决定是否跳过 */
export function resolveItemIdByName(name: string): number | null {
  return ITEM_ID_BY_NAME.get(name.trim()) ?? null;
}

/** 合成配件去重汇总：同一配件出现多次时合并为「名称 ×N」 */
export function groupItemIds(itemIds: number[]): Array<{ id: number; count: number }> {
  const counter = new Map<number, number>();
  for (const id of itemIds) counter.set(id, (counter.get(id) ?? 0) + 1);
  return Array.from(counter, ([id, count]) => ({ id, count }));
}

export const RUNES_DB =
  (gameDataSeed()?.runes as typeof GENERATED_RUNES_DB | undefined) ?? GENERATED_RUNES_DB;

// 同一强化可能出现在两种模式。以本版本海斗实测池判定归属和品质。
const tiers: Record<string, AugmentMeta["tier"]> = { prism: "棱彩", gold: "金色", silver: "银色" };
const base = GENERATED_AUGMENTS_DB;
const source = new Map([...base].reverse().map((a) => [a.name, a]));
function describe(a: AugmentMeta) {
  const clean = a.description.replace(/{{\s*Item_Keyword_OnHit\s*}}/g, "攻击特效");
  if (clean.includes("{{") || clean.includes("对局内提供对应强化")) {
    return MAYHEM_AUGMENT_DESCS[a.name] || HAIDOU_AUGMENT_STATS[a.name]?.description || "暂无完整说明，请以局内文字为准。";
  }
  return clean;
}

export const AUGMENTS_DB: AugmentMeta[] = (gameDataSeed()?.augments as AugmentMeta[] | undefined) ?? [
  ...Object.entries(snapshot.tiers).flatMap(([name, rarity]): AugmentMeta[] => {
    const a = source.get(name);
    if (!a) return [];
    return [{ ...a, id: a.mode === "海克斯大乱斗" ? a.id : "sea-" + a.id,
      description: describe(a), tier: tiers[rarity], mode: "海克斯大乱斗" }];
  }),
  ...base.filter((a) => a.mode === "斗魂竞技场").map((a) => ({ ...a, description: describe(a) })),
];
