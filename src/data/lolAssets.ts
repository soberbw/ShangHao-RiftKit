import {
  ALL_SELECTABLE_CHAMPIONS,
  GENERATED_CHAMPION_ALIASES,
} from "@/data/generatedChampions";
import { matchHomophoneOrPinyin } from "@/data/hanziPinyin";
import { ITEM_DISPLAY_OVERRIDES } from "@/data/itemOverrides";
import { ITEMS_DB, RUNES_DB } from "@/data/knowledgeBase";

const DDRAGON_VER = "16.24.1";

const CHAMPION_ALIASES: Record<string, string> = {
  ...GENERATED_CHAMPION_ALIASES,
  // ID -> Key (保留额外常用别称)
  "103": "Ahri",
  "64": "LeeSin",
  "145": "Kaisa",
  "412": "Thresh",
  "122": "Darius",
  "222": "Jinx",
  "777": "Yone",
  "117": "Lulu",
  "38": "Kassadin",
  "134": "Syndra",
  "112": "Viktor",
  "59": "JarvanIV",
  "254": "Vi",
  "78": "Poppy",
  "163": "Taliyah",
  "77": "Udyr",
  "157": "Yasuo",
  "61": "Orianna",
  "119": "Draven",
  "51": "Caitlyn",
  "523": "Aphelios",
  "111": "Nautilus",
  "89": "Leona",
  "497": "Rakan",
  "25": "Morgana",
  "201": "Braum",
  "143": "Zyra",
  "236": "Lucian",
  "429": "Kalista",
  "133": "Quinn",
  "67": "Vayne",
  "85": "Kennen",
  "516": "Ornn",
  "26": "Zilean",
  "238": "Zed",
  "7": "Leblanc",
  "80": "Pantheon",
  "84": "Akali",
  "131": "Diana",
  "54": "Malphite",
  "526": "Rell",
  "101": "Xerath",
  "53": "Blitzcrank",
  "555": "Pyke",
  "96": "KogMaw",
  "29": "Twitch",
  "24": "Jax",
  "11": "MasterYi",
  "106": "Volibear",
  "79": "Gragas",
  "99": "Lux",
  "81": "Ezreal",
  "517": "Sylas",
  "234": "Viego",
  "164": "Camille",
  "92": "Riven",
  "266": "Aatrox",
  "21": "MissFortune",
  "22": "Ashe",
  "55": "Katarina",
  "120": "Hecarim",
  "10": "Kayle",
  "887": "Gwen",
  "268": "Azir",
  "45": "Veigar",
  "30": "Karthus",
  "14": "Sion",
  "31": "Chogath",
  "36": "DrMundo",

  // 中文名 / 称号 -> Key
  阿狸: "Ahri",
  九尾妖狐: "Ahri",
  盲僧: "LeeSin",
  李青: "LeeSin",
  卡莎: "Kaisa",
  虚空之女: "Kaisa",
  锤石: "Thresh",
  魂锁典狱长: "Thresh",
  德莱厄斯: "Darius",
  诺克萨斯之手: "Darius",
  金克丝: "Jinx",
  暴走萝莉: "Jinx",
  永恩: "Yone",
  封魔剑魂: "Yone",
  璐璐: "Lulu",
  仙灵女巫: "Lulu",
  卡萨丁: "Kassadin",
  辛德拉: "Syndra",
  维克托: "Viktor",
  嘉文四世: "JarvanIV",
  皇子: "JarvanIV",
  蔚: "Vi",
  波比: "Poppy",
  岩雀: "Taliyah",
  乌迪尔: "Udyr",
  亚索: "Yasuo",
  发条魔灵: "Orianna",
  发条: "Orianna",
  德莱文: "Draven",
  凯特琳: "Caitlyn",
  厄斐琉斯: "Aphelios",
  泰坦: "Nautilus",
  曙光女神: "Leona",
  洛: "Rakan",
  莫甘娜: "Morgana",
  布隆: "Braum",
  婕拉: "Zyra",
  卢锡安: "Lucian",
  卡莉丝塔: "Kalista",
  奎因: "Quinn",
  薇恩: "Vayne",
  凯南: "Kennen",
  奥恩: "Ornn",
  基兰: "Zilean",
  劫: "Zed",
  乐芙兰: "Leblanc",
  潘森: "Pantheon",
  阿卡丽: "Akali",
  黛安娜: "Diana",
  墨菲特: "Malphite",
  芮尔: "Rell",
  泽拉斯: "Xerath",
  布里茨: "Blitzcrank",
  派克: "Pyke",
  克格莫: "KogMaw",
  老鼠: "Twitch",
  图奇: "Twitch",
  贾克斯: "Jax",
  剑圣: "MasterYi",
  沃利贝尔: "Volibear",
  古拉加斯: "Gragas",
  酒桶: "Gragas",
  拉克丝: "Lux",
  伊泽瑞尔: "Ezreal",
  塞拉斯: "Sylas",
  佛耶戈: "Viego",
  卡蜜尔: "Camille",
  锐雯: "Riven",
  亚托克斯: "Aatrox",
  厄运小姐: "MissFortune",
  艾希: "Ashe",
  卡特琳娜: "Katarina",
  赫卡里姆: "Hecarim",
  凯尔: "Kayle",
  格温: "Gwen",
  阿兹尔: "Azir",
  维迦: "Veigar",
  死歌: "Karthus",
  赛恩: "Sion",
  塞恩: "Sion",
  科加斯: "Chogath",
  蒙多: "DrMundo",
};

/**
 * 人工维护的别名：Data Dragon 正式名之外的常见叫法与带数量写法。
 * 正式装备名一律由 GENERATED_ITEMS_DB 派生，不再手工维护名称表。
 */
const ITEM_ALIASES: Record<string, number> = {
  // 兼容旧攻略的别名
  毁坏仪式: 123430,
  卢登的伙伴: 6655,
  卢登的回声: 6655,
  "生命药水x2": 2003,
  "生命药水 x2": 2003,
  红药: 2003,
  控制守卫: 2055,
};

const isClassicItem = (item: (typeof ITEMS_DB)[number]) => (item.modes ?? ["classic"]).includes("classic");
const ITEM_NAME_TO_ID: Record<string, number> = {
  // 非经典版本先写入，经典版本后写入覆盖：同名装备（如无尽之刃）始终解析到峡谷原版 ID
  ...Object.fromEntries(ITEMS_DB.filter((item) => !isClassicItem(item)).map((item) => [item.name, item.id])),
  ...Object.fromEntries(ITEMS_DB.filter(isClassicItem).map((item) => [item.name, item.id])),
  ...ITEM_ALIASES,
};

/**
 * 国服客户端叫法与 Data Dragon 的差异，展示时统一采用客户端叫法。
 * 只放确实存在译名分歧的装备，不做批量改写。
 */

const ITEM_ID_TO_NAME: Record<number, string> = Object.entries(ITEM_NAME_TO_ID).reduce<Record<number, string>>(
  (acc, [name, id]) => {
    if (!(id in acc)) acc[id] = name;
    return acc;
  },
  {},
);

for (const [id, name] of Object.entries(ITEM_DISPLAY_OVERRIDES)) {
  ITEM_ID_TO_NAME[Number(id)] = name;
}

const SPELL_FILE_NAMES: Record<number, string> = {
  1: "SummonerBoost.png",
  3: "SummonerExhaust.png",
  4: "SummonerFlash.png",
  6: "SummonerHaste.png",
  7: "SummonerHeal.png",
  11: "SummonerSmite.png",
  12: "SummonerTeleport.png",
  14: "SummonerDot.png",
  21: "SummonerBarrier.png",
  32: "SummonerSnowball.png",
};

const SPELL_NAMES: Record<number, string> = {
  1: "净化",
  3: "虚弱",
  4: "闪现",
  6: "幽灵疾步",
  7: "治疗术",
  11: "惩戒",
  12: "传送",
  14: "引燃",
  21: "屏障",
  32: "雪球",
};

const RUNE_ALIASES: Record<string, number> = {
  ...Object.fromEntries(RUNES_DB.map((r) => [r.name, r.id])),
  精密: 8000,
  主宰: 8100,
  巫术: 8200,
  启迪: 8300,
  坚决: 8400,
  强攻: 8005,
  致命节奏: 8008,
  征服者: 8010,
  迅捷步法: 8021,
  电刑: 8112,
  黑暗收割: 8128,
  丛刃: 9923,
  "召唤：艾黎": 8214,
  奥术彗星: 8229,
  相位猛冲: 8230,
  冰川增幅: 8351,
  启封的秘籍: 8360,
  先攻: 8369,
  不灭之握: 8437,
  余震: 8439,
  守护者: 8465,
};

const RUNE_ICON_PATH_BY_ID: Record<number, string> = Object.fromEntries(
  RUNES_DB.map((r) => [r.id, r.iconPath]),
);

const RUNE_ID_TO_NAME: Record<number, string> = Object.entries(RUNE_ALIASES).reduce<Record<number, string>>(
  (acc, [name, id]) => {
    acc[id] = name;
    return acc;
  },
  {},
);

type RankTierKey =
  | "iron"
  | "bronze"
  | "silver"
  | "gold"
  | "platinum"
  | "emerald"
  | "diamond"
  | "master"
  | "grandmaster"
  | "challenger";

function resolveChampionKey(ref: number | string): string | null {
  const s = String(ref).trim();
  if (!s) return null;
  if (CHAMPION_ALIASES[s]) return CHAMPION_ALIASES[s];
  // 匹配自带英文 Key
  if (/^[A-Za-z]+$/.test(s)) return s;
  return null;
}

export function getChampionIconUrl(ref: number | string): string | null {
  const key = resolveChampionKey(ref);
  if (!key) return null;
  return `/lol-assets/champions/${key}.webp`;
}

const CHAMP_LABEL_BY_ID: Record<number, string> = Object.fromEntries(
  ALL_SELECTABLE_CHAMPIONS.map((c) => [c.id, c.label.split(" · ")[0] ?? c.label]),
);
const CHAMP_LABEL_BY_KEY: Record<string, string> = Object.fromEntries(
  ALL_SELECTABLE_CHAMPIONS.map((c) => [c.key, c.label.split(" · ")[0] ?? c.label]),
);

export function getChampionDisplayName(ref: number | string): string {
  if (typeof ref === "number" && ref > 0) {
    return CHAMP_LABEL_BY_ID[ref] ?? `英雄#${ref}`;
  }
  const key = resolveChampionKey(ref);
  if (key && CHAMP_LABEL_BY_KEY[key]) return CHAMP_LABEL_BY_KEY[key];
  const str = String(ref).trim();
  if (/^\d+$/.test(str)) {
    const id = Number(str);
    return id > 0 ? CHAMP_LABEL_BY_ID[id] ?? `英雄#${id}` : "待选英雄";
  }
  return str || "待选英雄";
}

/** 展示用：只显示英雄名（label 里是「名字 · 称号」，称号仅用于搜索） */
export const championDisplayName = (label: string | undefined | null): string =>
  (label ?? "").split(" · ")[0] ?? "";

export interface SelectableChampionOption {
  id: number;
  key: string;
  label: string;
}

/** 英雄常见外号 / 俗称 / 缩写索引（支持按外号快速检索） */
const CHAMPION_NICKNAMES: Record<string, string[]> = {
  Aatrox: ["剑魔", "大剑魔", "jm"],
  Ahri: ["狐狸", "九尾", "al"],
  Akali: ["阿卡丽", "离群之刺", "akl"],
  Akshan: ["阿克尚", "影哨", "复活男", "aks"],
  Alistar: ["牛头", "老牛", "nt"],
  Ambessa: ["狼母", "安蓓萨", "铁血狼母"],
  Amumu: ["木木", "阿木木", "mm"],
  Anivia: ["冰鸟", "凤凰", "bn"],
  Annie: ["安妮", "火女", "an"],
  Aphelios: ["厄斐琉斯", "月男", "五把枪", "yn"],
  Ashe: ["艾希", "寒冰", "hb"],
  AurelionSol: ["龙王", "索尔", "lw"],
  Aurora: ["兔子", "阿萝拉", "双界灵兔"],
  Azir: ["沙皇", "黄鸡", "sh"],
  Bard: ["巴德", "游神", "bd"],
  Belveth: ["女皇", "虚空女皇", "卑尔维斯"],
  Blitzcrank: ["机器人", "jqr"],
  Brand: ["火男", "hn"],
  Braum: ["布隆", "大胡子", "bl"],
  Briar: ["贝蕾亚", "小脚丫", "吸血鬼"],
  Caitlyn: ["女警", "皮城女警", "nj"],
  Camille: ["青钢影", "卡蜜尔", "剪刀脚", "qgy"],
  Cassiopeia: ["蛇女", "sn"],
  Chogath: ["大虫子", "虫子", "dcz"],
  Corki: ["飞机", "库奇", "fj"],
  Darius: ["诺手", "小学生之手", "ns"],
  Diana: ["皎月", "戴安娜", "jy"],
  Draven: ["德莱文", "文森特", "dlw"],
  DrMundo: ["蒙多", "想去哪就去哪", "md"],
  Ekko: ["艾克", "时间刺客", "ak"],
  Elise: ["蜘蛛", "zz"],
  Evelynn: ["寡妇", "伊芙琳", "gf"],
  Ezreal: ["EZ", "小黄毛", "探险家"],
  Fiddlesticks: ["稻草人", "草人", "dcr"],
  Fiora: ["剑姬", "jj"],
  Fizz: ["小鱼人", "小鱼", "xyr"],
  Galio: ["加里奥", "石像鬼", "jla"],
  Gangplank: ["船长", "橘子", "cz"],
  Garen: ["盖伦", "草丛伦", "大宝剑", "gl"],
  Gnar: ["纳尔", "小纳尔", "ne"],
  Gragas: ["酒桶", "肉弹战车", "jt"],
  Graves: ["男枪", "nq"],
  Gwen: ["格温", "剪刀妹", "gw"],
  Hecarim: ["人马", "rm"],
  Heimerdinger: ["大头", "大发明家", "dt"],
  Hwei: ["彗", "毛笔", "异画师"],
  Illaoi: ["触手妈", "俄洛伊", "csm"],
  Irelia: ["刀妹", "dm"],
  Ivern: ["翠神", "艾翁", "小菊", "cs"],
  Janna: ["风女", "fn"],
  JarvanIV: ["皇子", "周杰伦", "嘉文", "hz"],
  Jax: ["武器", "武器大师", "wq"],
  Jayce: ["杰斯", "未来守护者", "js"],
  Jhin: ["烬", "戏命师", "四枪"],
  Jinx: ["金克丝", "萝莉", "jks"],
  Kaisa: ["卡莎", "ks"],
  Kalista: ["滑板鞋", "hbx"],
  Karma: ["扇子妈", "卡尔玛", "szm"],
  Karthus: ["死歌", "sg"],
  Kassadin: ["卡萨丁", "16级", "ksd"],
  Katarina: ["卡特", "不祥", "kt"],
  Kayle: ["天使", "正义天使", "ts"],
  Kayn: ["凯隐", "红凯", "蓝凯", "ky"],
  Kennen: ["凯南", "电耗子", "kn"],
  Khazix: ["螳螂", "tl"],
  Kindred: ["千珏", "羊灵", "qj"],
  Kled: ["克烈", "蜥蜴", "kl"],
  KogMaw: ["大嘴", "dz"],
  KSante: ["奎桑提", "黑哥", "kst"],
  Leblanc: ["妖姬", "诡术妖姬", "yj"],
  LeeSin: ["瞎子", "盲僧", "李青", "xz"],
  Leona: ["日女", "女坦", "曙光", "rn"],
  Lillia: ["小鹿", "莉莉娅", "xl"],
  Lissandra: ["冰女", "bn"],
  Lucian: ["奥巴马", "卢锡安", "双枪", "abm"],
  Lulu: ["璐璐", "露露", "ll"],
  Lux: ["光辉", "拉克丝", "gh"],
  Malphite: ["石头人", "混分巨兽", "str"],
  Malzahar: ["蚂蚱", "mz"],
  Maokai: ["大树", "ds"],
  MasterYi: ["剑圣", "易大师", "js"],
  Mel: ["梅尔", "流光镜影"],
  Milio: ["米利欧", "小火娃", "明烛"],
  MissFortune: ["女枪", "赏金", "好运姐", "nq"],
  MonkeyKing: ["猴子", "悟空", "齐天大圣", "孙悟空", "hz"],
  Mordekaiser: ["铁男", "莫德凯撒", "tn"],
  Morgana: ["莫甘娜", "黑盾", "mgn"],
  Naafiri: ["狗子", "纳亚菲利", "百裂冥犬"],
  Nami: ["娜美", "美人鱼", "nm"],
  Nasus: ["狗头", "内瑟斯", "gt"],
  Nautilus: ["泰坦", "深海泰坦", "tt"],
  Neeko: ["妮蔻", "变色龙", "nk"],
  Nidalee: ["豹女", "bn"],
  Nilah: ["尼菈", "水鞭"],
  Nocturne: ["梦魇", "魔腾", "关灯", "my"],
  Nunu: ["雪人", "努努", "xr"],
  Olaf: ["奥拉夫", "疯狗", "alf"],
  Orianna: ["发条", "球女", "ft"],
  Ornn: ["奥恩", "山羊", "打铁", "ae"],
  Pantheon: ["潘森", "斯巴达", "ps"],
  Poppy: ["波比", "小锤子", "bb"],
  Pyke: ["派克", "水鬼", "pk"],
  Qiyana: ["奇亚娜", "元素女皇", "qyn"],
  Quinn: ["奎因", "鸟人", "qy"],
  Rakan: ["洛", "幻翎"],
  Rammus: ["龙龟", "乌龟", "lg"],
  RekSai: ["挖掘机", "wjj"],
  Rell: ["芮尔", "铁骑"],
  Renata: ["烈娜塔", "炼金男爵"],
  Renekton: ["鳄鱼", "ey"],
  Rengar: ["狮子狗", "跳跳虎", "szg"],
  Riven: ["锐雯", "瑞文", "rw"],
  Rumble: ["兰博", "烤火", "lb"],
  Ryze: ["瑞兹", "光头", "rz"],
  Samira: ["莎弥拉", "转圈圈", "sml"],
  Sejuani: ["猪妹", "zm"],
  Senna: ["赛娜", "sn"],
  Seraphine: ["萨勒芬妮", "歌姬", "slfn"],
  Sett: ["腕豪", "劲夫", "叹为观止", "wh"],
  Shaco: ["小丑", "xc"],
  Shen: ["慎", "腰子", "yz"],
  Shyvana: ["龙女", "ln"],
  Singed: ["炼金", "lj"],
  Sion: ["老司机", "赛恩", "塞恩", "lsj"],
  Sivir: ["轮子妈", "lzm"],
  Skarner: ["蝎子", "xz"],
  Smolder: ["小火龙", "斯莫德", "xhl"],
  Sona: ["琴女", "36E", "qn"],
  Soraka: ["奶妈", "众星之子", "nm"],
  Swain: ["乌鸦", "wy"],
  Sylas: ["塞拉斯", "偷男", "sls"],
  Syndra: ["辛德拉", "球女", "xdl"],
  TahmKench: ["蛤蟆", "塔姆", "hm"],
  Taliyah: ["岩雀", "yq"],
  Talon: ["男刀", "泰隆", "nd"],
  Taric: ["宝石", "bs"],
  Teemo: ["提莫", "蘑菇", "tm"],
  Thresh: ["锤石", "灯笼", "cs"],
  Tristana: ["小炮", "xp"],
  Trundle: ["巨魔", "jm"],
  Tryndamere: ["蛮王", "蛮子", "五秒真男人", "mw"],
  TwistedFate: ["卡牌", "老千", "kp"],
  Twitch: ["老鼠", "图奇", "ls"],
  Udyr: ["乌迪尔", "拍拍熊", "wde"],
  Urgot: ["厄加特", "螃蟹", "px"],
  Varus: ["韦鲁斯", "维鲁斯", "wls"],
  Vayne: ["VN", "薇恩", "暗夜猎手"],
  Veigar: ["小法", "xf"],
  Velkoz: ["大眼", "维克兹", "dy"],
  Vex: ["熬夜波比", "薇古丝"],
  Vi: ["蔚", "拳姐"],
  Viego: ["破败王", "佛耶戈", "fyg"],
  Viktor: ["三只手", "维克托", "wkt"],
  Vladimir: ["吸血鬼", "xxg"],
  Volibear: ["狗熊", "雷霆咆哮", "gx"],
  Warwick: ["狼人", "lr"],
  Xayah: ["霞", "逆羽"],
  Xerath: ["泽拉斯", "三炮", "zls"],
  XinZhao: ["赵信", "菊花信", "zx"],
  Yasuo: ["风男", "快乐风男", "托儿索", "孤儿索", "ys"],
  Yone: ["永恩", "封魔", "风男弟弟", "ye"],
  Yorick: ["掘墓", "牧魂人", "jm"],
  Yunara: ["芸阿娜", "不破之誓"],
  Yuumi: ["猫咪", "悠米", "挂件", "mm"],
  Zaahen: ["亚恒", "不落魔锋"],
  Zac: ["扎克", "翔战士", "zk"],
  Zed: ["劫", "儿童劫", "火影劫"],
  Zeri: ["泽丽", "电耗子", "zl"],
  Ziggs: ["炸弹人", "zdr"],
  Zilean: ["时光", "基兰", "sg"],
  Zoe: ["佐伊", "暮光星灵", "zy"],
  Zyra: ["婕拉", "花女", "jl"],
};

export function getChampionNicknames(key: string): string[] {
  return CHAMPION_NICKNAMES[key] ?? [];
}

export function matchChampionSearch(
  champ: { id?: number; key: string; label?: string; name?: string; title?: string; roles?: string[] },
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (champ.key.toLowerCase().includes(q)) return true;
  if (champ.label?.toLowerCase().includes(q)) return true;
  if (champ.name?.toLowerCase().includes(q)) return true;
  if (champ.title?.toLowerCase().includes(q)) return true;
  if (champ.id !== undefined && String(champ.id) === q) return true;
  if (champ.roles?.some((r) => r.toLowerCase().includes(q))) return true;
  const aliases = getChampionNicknames(champ.key);
  if (aliases.some((alias) => alias.toLowerCase().includes(q))) return true;
  return matchHomophoneOrPinyin([champ.label, champ.name, champ.title, ...aliases], q);
}

export const SELECTABLE_CHAMPIONS: SelectableChampionOption[] = ALL_SELECTABLE_CHAMPIONS;

export function getChampionCdnFallbackUrl(ref: number | string): string | null {
  const key = resolveChampionKey(ref);
  if (!key) return null;
  return `https://ddragon.leagueoflegends.com/cdn/${DDRAGON_VER}/img/champion/${key}.png`;
}

export function getAbilityIconUrl(champKey: string, slot: "P" | "Q" | "W" | "E" | "R"): string {
  return `/lol-assets/abilities/${champKey}_${slot}.webp`;
}

export function getAbilityCdnFallbackUrl(champKey: string, slot: "P" | "Q" | "W" | "E" | "R"): string {
  return `https://cdn.communitydragon.org/latest/champion/${encodeURIComponent(champKey)}/ability-icon/${slot.toLowerCase()}`;
}

export function resolveItemId(ref: number | string): number | null {
  if (typeof ref === "number") return ref > 0 ? ref : null;
  const trimmed = ref.trim();
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return n > 0 ? n : null;
  }
  return ITEM_NAME_TO_ID[trimmed] ?? null;
}

export function getItemIconUrl(ref: number | string): string | null {
  const id = resolveItemId(ref);
  return id ? `/lol-assets/items/${id}.webp` : null;
}

export function getItemCdnFallbackUrl(ref: number | string): string | null {
  const id = resolveItemId(ref);
  return id ? `https://ddragon.leagueoflegends.com/cdn/${DDRAGON_VER}/img/item/${id}.png` : null;
}

export function getItemDisplayName(ref: number | string): string {
  if (typeof ref === "string" && !/^\d+$/.test(ref.trim())) return ref;
  const id = resolveItemId(ref);
  return id ? ITEM_ID_TO_NAME[id] ?? `装备 #${id}` : "空槽位";
}

export function getSpellIconUrl(spellId: number): string {
  return `/lol-assets/spells/${spellId}.webp`;
}

export function getSpellCdnFallbackUrl(spellId: number): string | null {
  const file = SPELL_FILE_NAMES[spellId];
  return file ? `https://ddragon.leagueoflegends.com/cdn/${DDRAGON_VER}/img/spell/${file}` : null;
}

export function getSpellDisplayName(spellId: number): string {
  return SPELL_NAMES[spellId] ?? `技能 #${spellId}`;
}

function resolveRuneId(ref: number | string): number | null {
  if (typeof ref === "number") return ref > 0 ? ref : null;
  const s = ref.trim();
  if (/^\d+$/.test(s)) return Number(s);
  return RUNE_ALIASES[s] ?? null;
}

export function getRuneIconUrl(ref: number | string): string | null {
  const id = resolveRuneId(ref);
  return id ? `/lol-assets/runes/${id}.webp` : null;
}

export function getRuneCdnFallbackUrl(ref: number | string): string | null {
  const id = resolveRuneId(ref);
  if (!id) return null;
  const p = RUNE_ICON_PATH_BY_ID[id];
  return p ? `https://ddragon.leagueoflegends.com/cdn/img/${p}` : `https://cdn.communitydragon.org/latest/perk/${id}`;
}

export function getSkinSplashUrl(champKey: string, skinNum: number): string {
  return `https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${champKey}_${skinNum}.jpg`;
}

export function getSkinTileUrl(champKey: string, skinNum: number): string {
  return `https://ddragon.leagueoflegends.com/cdn/img/champion/tiles/${champKey}_${skinNum}.jpg`;
}

export function getRuneDisplayName(ref: number | string): string {
  if (typeof ref === "string" && !/^\d+$/.test(ref.trim())) return ref;
  const id = resolveRuneId(ref);
  return id ? RUNE_ID_TO_NAME[id] ?? `符文 #${id}` : "未知符文";
}

function resolveRankTierKey(text?: string | null): RankTierKey {
  const lower = (text ?? "").toLowerCase();
  if (lower.includes("challenger") || lower.includes("王者")) return "challenger";
  if (lower.includes("grandmaster") || lower.includes("宗师")) return "grandmaster";
  if (lower.includes("master") || lower.includes("大师")) return "master";
  if (lower.includes("diamond") || lower.includes("钻石")) return "diamond";
  if (lower.includes("emerald") || lower.includes("翡翠")) return "emerald";
  if (lower.includes("platinum") || lower.includes("铂金") || lower.includes("白金")) return "platinum";
  if (lower.includes("gold") || lower.includes("黄金")) return "gold";
  if (lower.includes("silver") || lower.includes("白银")) return "silver";
  if (lower.includes("bronze") || lower.includes("青铜")) return "bronze";
  if (lower.includes("iron") || lower.includes("黑铁")) return "iron";
  return "emerald";
}

const RANK_TIER_CN: Record<string, string> = {
  CHALLENGER: "王者",
  GRANDMASTER: "宗师",
  MASTER: "大师",
  DIAMOND: "钻石",
  EMERALD: "翡翠",
  PLATINUM: "铂金",
  GOLD: "黄金",
  SILVER: "白银",
  BRONZE: "青铜",
  IRON: "黑铁",
  UNRANKED: "未定级",
  NONE: "未定级",
};

/** 将 LCU 英文段位（如 "EMERALD IV"、"MASTER I"）本地化为中文显示 */
export function formatRankTier(tierText?: string | null): string {
  const raw = (tierText ?? "").trim();
  if (!raw) return "未定级";
  const parts = raw.split(/\s+/);
  const head = parts[0]?.toUpperCase() ?? "";
  const cnTier = RANK_TIER_CN[head];
  if (!cnTier) return raw;
  if (head === "CHALLENGER" || head === "GRANDMASTER" || head === "MASTER" || head === "UNRANKED" || head === "NONE") {
    return cnTier;
  }
  const div = parts[1] ?? "";
  return div ? `${cnTier} ${div}` : cnTier;
}

export function getRankCrestUrl(tierText?: string | null): string {
  return `/lol-assets/ranks/${resolveRankTierKey(tierText)}.svg`;
}

const AUGMENT_ICON_SLUGS: Record<string, string> = {
  "aug-mystic-punch": "mysticpunch_large.png",
  "aug-jeweled-gauntlet": "jeweledgauntlet_large.png",
  "aug-marksmage": "marksmage_large.png",
  "aug-apex-inventor": "apexinventor_large.png",
  "aug-ocean-soul": "oceansoul_large.png",
  "aug-deft": "deft_large.png",
  "aug-goliath": "goliath_large.png",
  "aug-recursion": "recursion_large.png",
};

export function getAugmentIconUrl(id: string): string {
  return `/lol-assets/augments/${id}.webp`;
}

export function getAugmentCdnFallbackUrl(id: string): string | null {
  const file = AUGMENT_ICON_SLUGS[id];
  return file
    ? `https://raw.communitydragon.org/16.24/plugins/rcp-be-lol-game-data/global/default/assets/ux/cherry/augments/icons/${file}`
    : null;
}
