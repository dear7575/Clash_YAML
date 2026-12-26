/**
 * Clash 覆写 JS 脚本（ISP-APP · 双内核统一版）
 * 支持内核：FlClash v0.9.6+ Concord（Rust，默认）与 Mihomo（Clash.Meta）
 * 原作者：powerfullz  /  自用版：dear7575
 *
 * ===== 内核切换说明 =====
 * - 默认输出 Concord 内核配置（适配新版 FlClash，无需任何额外设置，直接导入即可）。
 * - 如需用于 Mihomo 内核客户端（Clash Verge Rev / Clash Party / 旧版 FlClash）：
 *   1. Sub-Store 可在脚本链接末尾加 #core=mihomo；
 *   2. 客户端直接挂载脚本时，将下方 DEFAULT_CORE 改为 "mihomo"。
 * - Concord 模式自动剥离 Mihomo 专有字段（empty-fallback、override-expr、geodata-loader、
 *   smart LightGBM 选项）与自定义 x- 标记键，前置代理集合改用标准 additional-suffix。
 *
 * ===== 可选 Tailscale 组网 =====
 * 仅在本地副本中将 tailscaleSSH.enabled 改为 true，并填写目标服务器的组网 IPv4。
 * 首次连接时在内核日志中打开授权链接。公开分享前请关闭开关并清空 IP。
 *
 * ===== 使用 IPRoyal ISP 代理 =====
 * 只需要填下面 ispProxy 的 server / port / username / password。
 * ChatGPT、Claude、AI服务均可独立手动选择出口：
 *   1. 三个 AI 组优先使用已配置的 ISP，谷歌服务可手动选 ISP。其余业务组及前置代理可直接选 VPS。
 *   2. 未配置有效 ISP 时默认 REJECT，可主动切换到固定节点或「手动选择」。
 *      客户端可能恢复此前保存的选择；已有配置请把三个 AI 分组手动切到 REJECT 一次。
 *   3. 保留原 AI UDP/QUIC 规则：ISP 未启用 UDP 时，AI 仅放行 TCP。
 * ISP_CHAIN=true 时，由「前置代理」连接 ISP，最终出口仍由配置的 ISP 提供。
 * 注意：不要把填了账号密码的脚本上传到公开仓库。
 *
 * 传入参数（Sub-Store 用 #core=concord&loadbalance=true&landing=true 传；FlClash / Clash Party 等不支持传参，直接改下面的默认值）：
 * - core:        目标内核，"concord"（默认，新版 FlClash）或 "mihomo"（旧版 FlClash / Clash Verge / Clash Party）
 * - loadbalance: 地区组用负载均衡（默认 false）
 * - landing:     默认识别 VPS、DediOne、ISP 等名称，动态集合按名称筛选。false 关闭出口展开和前置组（注入 ISP 时仍开启）
 * - ipv6:        同时设置内核和 DNS IPv6；未传时沿用输入值，均未设置时为 false
 * - full:        输出完整基础配置，用于纯内核启动（默认 false）
 * - keepalive:   启用 tcp-keep-alive（默认 true）
 * - fakeip:      DNS 使用 FakeIP（默认 true；false 则用 redir-host）
 * - blockstun:   拦截含 stun 的域名及 3478/5349 端口（默认 true；需要使用 TURN 通话时可关闭）
 *
 * 提速版（2026-12-04，仅改性能、不改规则/分组/去重/ISP 注入语义）：
 * 3586 节点时原版 buildProxyGroups 对每个策略组各跑一遍全部节点，
 * 每次都用带否定前瞻的地区正则、倍率正则反复测试，FlClash JS 引擎超时中断。
 * 本版一次循环同时完成地区归属、倍率判定、信息节点排除、落地判定、传输类型判定，
 * 各组只查预计算结果；倍率/关键字正则只编译一次；输出与原版一致。
 */

// ===================== ISP 节点配置（只改这里） =====================
const FRONT_GROUP = "前置代理";
// false = Clash 直连 ISP 代理（本机直连能通时用，和指纹浏览器一样）
// true  = 先走「前置代理」组再连 ISP（本机直连不通 / 需要隐藏本机 IP 时用）
const ISP_CHAIN = false;
const ispProxy = {
    name: "🇺🇸 美国ISP-落地",
    type: "socks5",
    server: "",          // ISP 的 SOCKS5 地址
    port: 12324,         // 以 IPRoyal 后台显示的 SOCKS5 端口为准
    username: "",
    password: "",
    udp: false           // 服务商明确支持 UDP ASSOCIATE 时可开启
};
// ===================== Tailscale SSH 配置（默认关闭） =====================
const tailscaleSSH = {
    enabled: false,      // true 开启，false 保持原有 SSH 分流
    ip: ""               // 目标服务器的 Tailscale IPv4，不含端口和掩码
};

const manualAIGroup = "手动使用「选择节点」";
const managedGroupKey = "x-clash-isp-generated";
// 默认适配新版 FlClash 的 Concord 内核；旧客户端或 Mihomo 内核请改为 "mihomo"（或传 #core=mihomo）
const DEFAULT_CORE = "concord";

// ===================== 参数解析 =====================
const inArg = typeof $arguments !== 'undefined' ? $arguments : {};

/**
 * 解析目标内核名称，仅接受 concord / mihomo，非法值回落默认内核。
 * @param {*} value 传入参数值
 * @param {string} defaultValue 默认内核名称
 * @returns {"concord"|"mihomo"} 规范化后的内核标识
 */
function parseCore(value, defaultValue) {
    const normalized = String(value ?? "").trim().toLowerCase();
    if (normalized === "concord" || normalized === "mihomo") return normalized;
    return defaultValue;
}

function parseBool(value) {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return value.toLowerCase() === "true" || value === "1";
    return false;
}

// 传入则按传入值解析，未传入用默认值（修复原 `parseBool(x) || true` 无法关闭的问题）
function getBoolArg(value, defaultValue) {
    if (value === undefined || value === null || value === "") return defaultValue;
    return parseBool(value);
}

const targetCore = parseCore(inArg.core, DEFAULT_CORE),
    isConcord = targetCore === "concord",
    loadBalance = getBoolArg(inArg.loadbalance, false),
    landing = getBoolArg(inArg.landing, null),
    ipv6Enabled = getBoolArg(inArg.ipv6, false),
    fullConfig = getBoolArg(inArg.full, false),
    keepAliveEnabled = getBoolArg(inArg.keepalive, true),
    fakeIPEnabled = getBoolArg(inArg.fakeip, true),
    blockStun = getBoolArg(inArg.blockstun, true);

// ===================== 关键字 / 过滤规则 =====================
// ISP / 家宽 / 落地类节点关键字
// VPS 即使标为“落地”也能当前置。明确标为 ISP 的节点始终只作出口。
const vpsSource = "(?:^|[^A-Za-z])VPS(?:$|[^A-Za-z])|DediOne";
const ispOnlySource = "(?:^|[^A-Za-z])ISP(?:$|[^A-Za-z])";
const landingLabels = "家宽|家庭|家庭宽带|商宽|商业宽带|星链|Starlink|落地";
const landingKeywordSource = [landingLabels, vpsSource, ispOnlySource].join("|");
const frontBlockedSource = "^(?!.*(?:" + vpsSource + ")).*(?:" + landingLabels + ")";
const ispOnlyRegex = new RegExp(ispOnlySource, "i");
const vpsRegex = new RegExp(vpsSource, "i");
const ispRegex = new RegExp(landingKeywordSource, "i");

// 低倍率 / 高倍率
const lowCostKeywordSource = "低倍率|省流|大流量|实验性";
const highCostKeywordSource = "高倍率|高速|旗舰|专线|VIP|Premium";
const multiplierNumberSource = "\\d+(?:\\.\\d+)?";
const lowMultiplierValueSource = "0(?:\\.\\d+)?";
const highMultiplierValueSource = "(?:1\\.(?:0*[1-9]\\d*)|(?:[2-9]\\d*|1\\d+)(?:\\.\\d+)?)";

function buildMultiplierSource(value) {
    // 小数点属于数字；1.0x 和 0.5x 都只能从完整倍率开头匹配。
    const left = "(?:^|[^\\dA-Za-z.])", right = "(?:$|[^\\dA-Za-z.])";
    return [
        left + "[x×]\\s*" + value + right,
        left + value + "\\s*[x×]" + right,
        "倍率\\s*[:：]?\\s*" + value + right,
        left + value + "\\s*倍率" + right
    ].join("|");
}
function costPattern(value, keywords) {
    const numeric = buildMultiplierSource(value);
    // 节点明确标注倍率时，按数值归类，避免 VIP 1x 被计入高倍率。
    return "(?:" + numeric + ")|^(?!.*(?:" + buildMultiplierSource(multiplierNumberSource) + ")).*(?:" + keywords + ")";
}
const lowCostMatchSource = costPattern(lowMultiplierValueSource, lowCostKeywordSource);
const highCostMatchSource = costPattern(highMultiplierValueSource, highCostKeywordSource);
const nonProxyKeywordSource = "DIRECTLY|DIRECT|过期|到期|官网|测速|订阅|重置|网址|失效|Expire|Expired|Invalid";
const leadingTrafficInfoSource = "(?:^|[\\s|])(?:剩余|套餐|流量|Traffic|Remaining)";

// 提速：倍率 / 关键字正则只编译一次。
// 原版 candidates 每次调用都 new RegExp；低/高倍率判定在 44 个地区组 + 高低倍率组里
// 对每个节点重复执行，倍率正则还含否定前瞻。以下与原 costPattern 语义逐项等价：
// 低倍率 = 命中低倍率数值，或（无任何倍率数值 且 命中低倍率关键字）；高倍率同理。
const lowNumericRegex = new RegExp(buildMultiplierSource(lowMultiplierValueSource), "iu");
const highNumericRegex = new RegExp(buildMultiplierSource(highMultiplierValueSource), "iu");
const anyNumericRegex = new RegExp(buildMultiplierSource(multiplierNumberSource), "iu");
const lowKeywordRegex = new RegExp(lowCostKeywordSource, "iu");
const highKeywordRegex = new RegExp(highCostKeywordSource, "iu");
// 倍率数值正则都含 x / × / 倍其中之一，名字里一个都没有就直接跳过数值判定。
const multiplierCharRegex = /[x×倍]/;
const nonProxyKeywordRegex = new RegExp(nonProxyKeywordSource, "iu");
const leadingTrafficInfoRegex = new RegExp(leadingTrafficInfoSource, "iu");
const frpKeywordRegex = /(?:^|[^A-Za-z])FRP(?:$|[^A-Za-z])/iu;

// ===================== 地区元数据 =====================
const K = "https://cdn.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/";
const KT = "https://testingcf.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/";
const KR = "https://raw.githubusercontent.com/Koolson/Qure/master/IconSet/Color/";
const V = "https://fastly.jsdelivr.net/gh/clash-verge-rev/clash-verge-rev.github.io@main/docs/assets/icons/flags/";
const TW = "https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/";

const region = (flag, pattern, icon) => ({flag, pattern, icon});

// 顺序即匹配优先级：更具体的放前面（如印度尼西亚必须在印度之前，否则「印度尼西亚」会被判成印度）
const countriesMeta = {
    "香港": region("🇭🇰", "(?i)香港|深港|沪港|(?:^|[^一-龥])港(?=$|[^一-龥])|\\bHK\\b|Hong ?Kong|🇭🇰", K + "Hong_Kong.png"),
    "澳门": region("🇲🇴", "(?i)澳门|\\bMO\\b|Macau|Macao|🇲🇴", K + "Macao.png"),
    "台湾": region("🇹🇼", "(?i)台北|台中|台南|台湾|新北|彰化|\\bTW\\b|Taiwan|🇹🇼", K + "Taiwan.png"),
    "新加坡": region("🇸🇬", "(?i)新加坡|狮城|\\bSG\\b|Singapore|🇸🇬", K + "Singapore.png"),
    "日本": region("🇯🇵", "(?i)日本|川日|东京|大阪|泉日|埼玉|沪日|深日|\\bJP\\b|Japan|🇯🇵", K + "Japan.png"),
    "韩国": region("🇰🇷", "(?i)\\bKR\\b|\\bKOR\\b|Korea|首尔|韩国|韓國|(?:^|[^一-龥])[韩韓](?=$|[^一-龥])|🇰🇷", K + "Korea.png"),
    "美国": region("🇺🇸", "(?i)美国|(?:^|[^一-龥])美(?=$|[^一-龥])|硅谷|洛杉矶|圣何塞|\\bUS\\b|\\bUSA\\b|United States|America|🇺🇸", K + "United_States.png"),
    "加拿大": region("🇨🇦", "(?i)加拿大|多伦多|温哥华|\\bCA\\b|\\bCAN\\b|Canada|🇨🇦", K + "Canada.png"),
    "英国": region("🇬🇧", "(?i)英国|伦敦|曼城|\\bUK\\b|\\bGB\\b|United Kingdom|🇬🇧", K + "United_Kingdom.png"),
    "澳大利亚": region("🇦🇺", "(?i)澳洲|澳大利亚|悉尼|墨尔本|\\bAU\\b|Australia|🇦🇺", K + "Australia.png"),
    "德国": region("🇩🇪", "(?i)德国|(?:^|[^一-龥])德(?=$|[^一-龥])|法兰克福|\\bDE\\b|\\bGER\\b|Germany|🇩🇪", K + "Germany.png"),
    "法国": region("🇫🇷", "(?i)法国|(?:^|[^一-龥])法(?=$|[^一-龥])|巴黎|\\bFR\\b|France|🇫🇷", K + "France.png"),
    "俄罗斯": region("🇷🇺", "(?i)俄罗斯|(?:^|[^一-龥])俄(?=$|[^一-龥])|莫斯科|\\bRU\\b|\\bRUS\\b|Russia|🇷🇺", K + "Russia.png"),
    "泰国": region("🇹🇭", "(?i)泰国|(?:^|[^一-龥])泰(?=$|[^一-龥])|曼谷|\\bTH\\b|Thailand|🇹🇭", K + "Thailand.png"),
    "印度尼西亚": region("🇮🇩", "(?i)印尼|印度尼西亚|雅加达|\\bID\\b|Indonesia|🇮🇩", V + "id.svg"),
    "印度": region("🇮🇳", "(?i)印度|孟买|\\bIN\\b|\\bIND\\b|India|🇮🇳", K + "India.png"),
    "马来西亚": region("🇲🇾", "(?i)马来西亚|马来|吉隆坡|\\bMY\\b|Malaysia|🇲🇾", K + "Malaysia.png"),
    "荷兰": region("🇳🇱", "(?i)荷兰|阿姆斯特丹|\\bNL\\b|Netherlands|🇳🇱", V + "nl.svg"),
    "瑞士": region("🇨🇭", "(?i)瑞士|苏黎世|\\bCH\\b|Switzerland|🇨🇭", V + "ch.svg"),
    "瑞典": region("🇸🇪", "(?i)瑞典|斯德哥尔摩|\\bSE\\b|Sweden|🇸🇪", V + "se.svg"),
    "挪威": region("🇳🇴", "(?i)挪威|奥斯陆|\\bNO\\b|Norway|🇳🇴", V + "no.svg"),
    "芬兰": region("🇫🇮", "(?i)芬兰|赫尔辛基|\\bFI\\b|Finland|🇫🇮", KT + "Finland.png"),
    "丹麦": region("🇩🇰", "(?i)丹麦|哥本哈根|\\bDK\\b|Denmark|🇩🇰", V + "dk.svg"),   // 修复：原图标 URL 缺 clash-verge-rev/ 路径
    "意大利": region("🇮🇹", "(?i)意大利|米兰|罗马|\\bIT\\b|Italy|🇮🇹", V + "it.svg"),
    "西班牙": region("🇪🇸", "(?i)西班牙|马德里|\\bES\\b|\\bESP\\b|Spain|🇪🇸", V + "es.svg"),
    "奥地利": region("🇦🇹", "(?i)奥地利|维也纳|\\bAT\\b|Austria|🇦🇹", V + "at.svg"),
    "比利时": region("🇧🇪", "(?i)比利时|布鲁塞尔|\\bBE\\b|Belgium|🇧🇪", V + "be.svg"),
    "菲律宾": region("🇵🇭", "(?i)菲律宾|马尼拉|\\bPH\\b|Philippines|🇵🇭", KT + "Philippines.png"),
    "阿根廷": region("🇦🇷", "(?i)阿根廷|布宜诺斯|\\bAR\\b|Argentina|🇦🇷", KT + "Argentina.png"),
    "越南": region("🇻🇳", "(?i)越南|河内|胡志明|\\bVN\\b|Vietnam|🇻🇳", V + "vn.svg"),
    "巴西": region("🇧🇷", "(?i)巴西|圣保罗|里约|\\bBR\\b|Brazil|🇧🇷", KT + "Brazil.png"),
    "罗马尼亚": region("🇷🇴", "(?i)罗马尼亚|布加勒斯特|\\bRO\\b|Romania|🇷🇴", V + "ro.svg"),
    "波兰": region("🇵🇱", "(?i)波兰|华沙|\\bPL\\b|Poland|🇵🇱", V + "pl.svg"),
    "土耳其": region("🇹🇷", "(?i)土耳其|伊斯坦布尔|\\bTR\\b|Turkey|🇹🇷", KR + "Turkey.png"),
    "爱尔兰": region("🇮🇪", "(?i)爱尔兰|都柏林|\\bIE\\b|Ireland|🇮🇪", V + "ie.svg"),
    "捷克": region("🇨🇿", "(?i)捷克|布拉格|\\bCZ\\b|Czech|🇨🇿", V + "cz.svg"),
    "新西兰": region("🇳🇿", "(?i)新西兰|奥克兰|\\bNZ\\b|New Zealand|🇳🇿", V + "nz.svg"),
    "南非": region("🇿🇦", "(?i)南非|开普敦|\\bZA\\b|South Africa|🇿🇦", V + "za.svg"),
    "墨西哥": region("🇲🇽", "(?i)墨西哥|墨西哥城|\\bMX\\b|Mexico|🇲🇽", V + "mx.svg"),
    "以色列": region("🇮🇱", "(?i)以色列|特拉维夫|\\bIL\\b|Israel|🇮🇱", V + "il.svg"),
    "葡萄牙": region("🇵🇹", "(?i)葡萄牙|里斯本|\\bPT\\b|Portugal|🇵🇹", V + "pt.svg"),
    // 区域标签放最后，避免带国家的节点被宽泛规则提前命中
    "欧洲": region("🇪🇺", "(?i)欧洲|欧盟|\\bEU\\b|Europe|🇪🇺", TW + "1f1ea-1f1fa.svg"),
    "联合国": region("🇺🇳", "(?i)联合国|\\bUN\\b|United Nations|🇺🇳", TW + "1f1fa-1f1f3.svg")
};

const unclassifiedCountryIcon = K + "Nfcloud.png";

function normalizeCountryPattern(pattern) {
    return pattern
        .replace(/^\(\?i\)/, '')
        .replace(/\(\?=\$\|/g, '(?:$|')
        .replace(/\\b([A-Z]{2,3})\\b/g, '(?:^|[^A-Za-z])$1(?:$|[^A-Za-z])');
}

const countryOrder = Object.keys(countriesMeta);
const countryMatchSource = Object.values(countriesMeta).map(m => normalizeCountryPattern(m.pattern)).join("|");

const flagCompiledRegex = Object.entries(countriesMeta).map(([country, meta]) => ({
    country,
    flag: meta.flag,
    regex: new RegExp(normalizeCountryPattern(meta.pattern), 'i')
}));
const existingFlagRegex = /[\u{1F1E6}-\u{1F1FF}]{2}/u;

// 提速：地区旗标 → 元数据序号；全部旗标合一正则，单次扫描找旗。
const flagToIndex = new Map(Object.values(countriesMeta).map((m, i) => [m.flag, i]));
const allFlagsRegex = new RegExp(Object.values(countriesMeta).map(m => m.flag).join("|"), "gu");

// ===================== 规则集 =====================
const GEO = "https://github.com/MetaCubeX/meta-rules-dat/raw/refs/heads/meta/geo";
const LOYAL = "https://fastly.jsdelivr.net/gh/Loyalsoldier/clash-rules@release";
const B7 = "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash";

// MetaCubeX mrs：key 为 provider 名，name 为 geosite/geoip 文件名
const geosite = (key, name = key) => ({
    type: "http", format: "mrs", behavior: "domain", interval: 86400,
    url: `${GEO}/geosite/${name}.mrs`, path: `./ruleset/${key}.mrs`
});
const geoip = (key, name = key) => ({
    type: "http", format: "mrs", behavior: "ipcidr", interval: 86400,
    url: `${GEO}/geoip/${name}.mrs`, path: `./ruleset/${key}.mrs`
});
const loyal = (key, behavior = "domain") => ({
    type: "http", behavior, format: "yaml", interval: 86400,
    url: `${LOYAL}/${key}.txt`, path: `./ruleset/${key}.yaml`
});
const b7 = (key, dir) => ({
    type: "http", behavior: "classical", format: "yaml", interval: 86400,
    url: `${B7}/${dir}/${dir}.yaml`, path: `./ruleset/${key}.yaml`
});
const inline = payload => ({type: "inline", behavior: "domain", payload});

// 钱包 / 银行 / 交易所独立分组。仅列已确认的品牌域名，包含其子域名。
// 共享的登录、风控、RPC、支付服务不强行归属单一钱包，避免互相抢流量。
// iFAST GB 为同一服务；Krak 与 Kraken 的共享接口无法只凭域名区分 App。
// 官方网站 / 官方应用发布页的品牌图标。已检查图片内容，避免 HTML 或 ICO 解码兼容问题。
const walletIcons = {
    "wallet-wise":"https://wise.com/public-resources/assets/icons/wise-personal/android_chrome_192x192.png",
    "wallet-plasmaone":"https://www.plasma.org/apple-icon.png",
    "wallet-krak":"https://assets-cms.kraken.com/images/51n36hrp/facade/f31a66ac606c28888ae08d3b66b521bfd66d61d6-180x180.png",
    "wallet-lava":"https://framerusercontent.com/images/ASmWP6UNfmsyNPPG6iqeoEZhI.png",
    "wallet-safepal":"https://play-lh.googleusercontent.com/oJySFa2HQ9IQWvUqf9UEjNlrIjpj_K8iKkKZ6VIolwzGa_F-ftSRmXmU6l7HbNLdncfP9omPyflBBFj2ewRaY0A=w240-h480",
    "wallet-binance":"https://play-lh.googleusercontent.com/AszKJvepgh4ET5vuIbLqJoFD5QU4OhGMqJ6AdpskXjIqh0tr1uyq7VOkbvHXLsPWoMTClCiIKyIBDE1k7efB=w240-h480",
    "wallet-neverless":"https://neverless.com/apple-touch-icon-152x152.png",
    "wallet-ifastgb":"https://static.ifastgb.com/favicon.ico",
    "wallet-okx":"https://www.okx.com/cdn/assets/imgs/253/59830BB78B18A776.png",
    "wallet-kraken":"https://assets-cms.kraken.com/images/51n36hrp/facade/9474a9e3b5bffed0320adc2f5bdd46d424b8a8ab-360x360.png",
    "wallet-bitget":"https://web3.bitget.com/apple-touch-icon.png",
    "wallet-bybit":"https://play-lh.googleusercontent.com/8QvJsNNgtd-m28dkcxJjCz19Xwrp7-wjUtqLd1X5qeFvD_dvFBkrcyBLmWap-bf75ruO6Tmp0Tz6T92TTBSB=w240-h480",
    "wallet-payfun":"https://play-lh.googleusercontent.com/pU7ldijk6k3S2wcNWsiASeYGrejykMGg0uKsNQh2WX46hWJeVfdnZRhYimAii3wvb5Jd5RxVYJLDaO2pJWp36w=w240-h480",
    "wallet-quppy":"https://www.google.com/s2/favicons?domain=quppy.com&sz=128",
    "wallet-lemfi":"https://www.google.com/s2/favicons?domain=lemfi.com&sz=128",
    "wallet-gate":"https://www.google.com/s2/favicons?domain=gate.com&sz=128",
};
const walletServices = [
    {name:"Wise", key:"wallet-wise", domains:["wise.com", "transferwise.com", "wiseturkiye.com.tr"], hosts:["public.envoy.tw.ee", "consumer-onboarding-service.envoy.tw.ee", "wise-app.sng.link"], apps:["com.transferwise.android"], source:"https://docs.wise.com/guides/developer"},
    {name:"PlasmaOne", key:"wallet-plasmaone", domains:["plasma.org", "plasma.to"], hosts:["plasmaone.onelink.me"], apps:["to.plasma.one.application"], source:"https://www.plasma.org/"},
    {name:"Krak", key:"wallet-krak", domains:["krak.app"], apps:["com.kraken.pay.app"], source:"https://www.krak.app/"},
    {name:"Lava", key:"wallet-lava", domains:["lava.xyz", "lava.mobi"], apps:["com.lavamobile"], source:"https://app.lava.xyz/"},
    {name:"SafePal", key:"wallet-safepal", domains:["safepal.com", "safepal.io"], hosts:["safepalsupport.zendesk.com"], apps:["io.safepal.wallet"], source:"https://www.safepal.com/en/download"},
    {name:"币安", key:"wallet-binance", domains:["binance.com", "bnbstatic.com", "binance.vision"], apps:["com.binance.dev"], source:"https://developers.binance.com/en/docs/products/spot/rest-api"},
    {name:"Neverless", key:"wallet-neverless", domains:["neverless.com"], apps:["money.boku.android"], source:"https://neverless.com/"},
    {name:"iFAST GB", key:"wallet-ifastgb", domains:["ifastgb.com"], apps:["com.ifast.gb", "com.ifast.dtb"], source:"https://api-collection.ifastgb.com/"},
    {name:"欧易", key:"wallet-okx", domains:["okx.com", "okex.org"], hosts:["static.coinall.ltd", "static.jingyunyilian.com", "static.okx.ac", "static.okx.cab", "static.okx.pro", "static.okx.reise", "www.okx.ai"], apps:["com.okinc.okex.gp", "com.okx.wallet"], source:"https://www.okx.com/docs-v5/en/"},
    {name:"Kraken", key:"wallet-kraken", domains:["kraken.com"], hosts:["services.payward.com", "k.k.xyz", "w.k.xyz"], apps:["com.kraken.invest.app", "com.kraken.trade", "com.kraken.superwallet"], source:"https://docs.kraken.com/"},
    {name:"Bitget Wallet", key:"wallet-bitget", domains:["web3.bitget.com", "portal-web3.bitget.com", "web3.bitget.cloud", "web3.bitget.site", "web3.bgw.live", "web3.bgw.world", "web3.bknode.vip", "bitkeep.com", "bitkeep.vip", "bitkeep.io", "bitkeep.fun", "bgwapi.io", "bkcode.vip"], hosts:["web-ssr.bitkeep.zone", "newshare.bwb.global", "cdn.jjdsn.site", "static-web.jjdsn.vip", "bitgetwallet.onelink.me"], apps:["com.bitkeep.wallet"], source:"https://web3.bitget.com/en/docs/authentication"},
    {name:"Bybit", key:"wallet-bybit", domains:["bybit.com", "bytick.com", "bybit.tr", "bybit.kz", "bybitgeorgia.ge", "bybit.ae", "bybit.eu", "bybit.id", "bycsi.com"], hosts:["api.manepa.jp", "api-testnet.manepa.jp", "api.spark-fintech.com", "api-testnet.spark-fintech.com", "bybit.zendesk.com"], apps:["com.bybit.app"], source:"https://bybit-exchange.github.io/docs/v5/guide"},
    {name:"PayFun", key:"wallet-payfun", domains:["payfun.com"], apps:["payfun.keysecure.android"], source:"https://www.payfun.com/"},
    {name:"Quppy", key:"wallet-quppy", domains:["quppy.com"], apps:["com.quppy"], source:"https://quppy.com/en/download"},
    {name:"LemFi", key:"wallet-lemfi", domains:["lemfi.com", "lemonade.finance"], apps:["com.lemonadeFinance.android"], source:"https://lemfi.com/"},
    {name:"Gate", key:"wallet-gate", domains:["gate.com", "gate.io", "gateapp.org"], apps:["com.gateio.gateio"], source:"https://www.gate.com/"}
];

// 手机常用分组。专用域名只补充明确归属的服务，共用登录、下载和 CDN 优先按应用识别。
const mobileServices = [
    {name:"音乐服务", key:"app-music", icon:"Spotify", prefer:"美国节点",
        apps:["com.spotify.music", "com.apple.android.music", "com.google.android.apps.youtube.music", "com.aspiro.tidal", "deezer.android.app"],
        domains:["music.youtube.com", "music.apple.com", "spotify.com", "scdn.co", "tidal.com", "tidalhifi.com", "deezer.com", "dzcdn.net"],
        sets:["applemusic"]},
    {name:"影视服务", key:"app-video", icon:"Netflix", prefer:"新加坡节点",
        apps:["com.netflix.mediaclient", "com.disney.disneyplus", "com.wbd.stream", "com.hulu.plus", "com.amazon.avod.thirdpartyclient", "com.apple.atve.sony.appletv", "com.apple.atve.androidtv.appletv"],
        domains:["primevideo.com", "amazonvideo.com", "aiv-cdn.net", "tv.apple.com", "play.max.com", "hbomax.com"],
        sets:["netflix-mrs", "hulu", "disney", "hbo"]},
    {name:"港台影视", key:"app-hktw-video", icon:"ForeignMedia", prefer:"香港节点",
        apps:["com.phoenix.read.oversea.gp", "tw.com.gamer.android.animad"],
        domains:["hongguoduanju.com", "gamer.com.tw"],
        sets:["bahamut-mrs"]},
    {name:"YouTube", key:"app-youtube", icon:"YouTube", prefer:"香港节点",
        apps:["com.google.android.youtube", "com.google.android.apps.youtube.kids", "com.google.android.youtube.tv"],
        domains:["youtube.com", "youtu.be", "youtubekids.com"], sets:["youtube"]},
    {name:"TikTok", key:"app-tiktok", icon:"TikTok", fixed:true,
        apps:["com.zhiliaoapp.musically", "com.ss.android.ugc.trill", "com.zhiliaoapp.musically.go", "com.ss.android.ugc.tiktok.lite"],
        domains:["tiktok.com", "tiktokcdn.com"], sets:["tiktok-mrs"]},
    {name:"游戏服务", key:"app-games", icon:"Game", prefer:"香港节点",
        apps:["com.valvesoftware.android.steam.community", "com.microsoft.xboxone.smartglass", "com.scee.psxandroid", "com.nintendo.znca", "com.epicgames.portal"],
        domains:["xbox.com", "xboxlive.com", "playstation.com", "playstation.net", "nintendo.com", "nintendo.net"],
        sets:["steam", "epicgames", "ea", "ubisoft", "blizzard"]},
    {name:"社交平台", key:"app-social", icon:"Twitter", fixed:true,
        apps:["com.twitter.android", "com.instagram.android", "com.instagram.barcelona", "com.facebook.katana", "com.reddit.frontpage", "com.linkedin.android"],
        domains:["threads.net", "threads.com", "x.com", "linux.do", "ldstatic.com"], sets:["twitter", "facebook", "instagram", "linkedin", "reddit"]},
    {name:"即时通讯", key:"app-chat", icon:"Telegram", prefer:"香港节点",
        apps:["org.telegram.messenger", "org.telegram.messenger.web", "com.whatsapp", "com.whatsapp.w4b", "com.discord", "org.thoughtcrime.securesms", "jp.naver.line.android", "com.facebook.orca"],
        domains:["signal.org", "signal.art", "line.me", "line-apps.com", "line-scdn.net", "messenger.com"],
        sets:["telegram-mrs", "discord", "whatsapp"]},
    {name:"海外购物", key:"app-shopping", icon:"Amazon", prefer:"美国节点",
        apps:["com.amazon.mShop.android.shopping", "com.ebay.mobile", "com.alibaba.aliexpresshd", "com.einnovation.temu"],
        domains:["amazon.com", "amazon.co.jp", "amazon.co.uk", "ebay.com", "ebayimg.com", "aliexpress.com", "temu.com"]},
    {name:"云盘存储", key:"app-drive", icon:"Google_Drive", prefer:"低倍率节点",
        apps:["com.dropbox.android", "com.microsoft.skydrive", "com.google.android.apps.docs", "mega.privacy.android.app"],
        domains:["drive.google.com", "drive.usercontent.google.com", "drive.googleapis.com", "mega.nz", "mega.io", "mega.co.nz"],
        sets:["dropbox", "onedrive-mrs"]},
    {name:"应用商店", key:"app-store", icon:"App_Store", prefer:"美国节点",
        apps:["com.android.vending", "com.apkmirror.helper.prod", "org.fdroid.fdroid"],
        domains:["play.google.com", "play.googleapis.com", "android.clients.google.com", "apps.apple.com", "itunes.apple.com", "apkmirror.com", "f-droid.org"]},
    {name:"国际支付", key:"app-payment", icon:"PayPal", fixed:true, first:"香港节点",
        apps:["com.paypal.android.p2pmobile", "com.paypal.merchant.client", "com.stripe.android.dashboard"],
        domains:["paypal.com", "paypalobjects.com", "stripe.com", "stripe.network"], sets:["paypal", "visa", "mastercard", "stripe"]},
    {name:"教育学术", key:"app-education", icon:"Scholar", prefer:"选择节点",
        apps:["org.coursera.android", "org.edx.mobile", "com.udemy.android", "org.khanacademy.android"],
        domains:["scholar.google.com", "scholar.googleusercontent.com", "arxiv.org"], sets:["coursera", "edx", "udemy", "khanacademy", "category-scholar-!cn"]},
    {name:"成人媒体", key:"app-adult", icon:"Pornhub", prefer:"低倍率节点",
        apps:["com.pornhub.app"], domains:["pornhub.com", "phncdn.com", "xvideos.com", "xnxx.com", "xhamster.com"], sets:["category-porn"]},
    {name:"下载服务", key:"app-download", icon:"Download", prefer:"低倍率节点",
        apps:["com.dv.adm", "org.freedownloadmanager.fdm"],
        domains:["dl.google.com", "download.microsoft.com", "windowsupdate.com", "swcdn.apple.com", "updates.cdn-apple.com", "release-assets.githubusercontent.com", "downloads.sourceforge.net"]},
    {name:"网络检测", key:"app-test", icon:"Speedtest", prefer:"选择节点",
        apps:["org.zwanoo.android.speedtest", "com.netflix.Speedtest", "com.ubnt.usurvey"],
        domains:["speedtest.net", "ooklaserver.net", "fast.com", "ipinfo.io", "ipify.org", "ip.sb", "ifconfig.me", "ipleak.net", "browserleaks.com", "speed.cloudflare.com"],
        hosts:["2026.ip138.com", "my.ip.cn"], sets:["category-speedtest"]}
];

/**
 * 优先匹配 Android 包名，再匹配专用域名，最后使用宽泛的远程规则集。
 * @param {Array<Object>} services 按优先级排列的应用定义
 * @returns {string[]} 每个条件附带拒绝兜底，防止不支持 UDP 时切换出口
 */
function buildAppRules(services) {
    const rules = [];
    const add = (condition, name) => rules.push(condition + "," + name, condition + ",REJECT");
    for (const service of services) {
        for (const app of service.apps) add("PROCESS-NAME," + app, service.name);
    }
    for (const service of services) add("RULE-SET," + service.key, service.name);
    for (const service of services) {
        for (const key of service.sets || []) add("RULE-SET," + key, service.name);
    }
    return rules;
}

const ruleProviders = {
    ...Object.fromEntries([...walletServices, ...mobileServices].map(service => [
        service.key, inline([...service.domains.map(domain => "+." + domain), ...(service.hosts || [])])
    ])),
    "overseas-ai-extra": inline([
        "+.lovable.dev", "+.bolt.new", "+.v0.app", "+.v0.dev", "+.replit.com", "+.augmentcode.com",
        "+.ampcode.com", "+.kilo.ai", "+.kilocode.ai", "+.aider.chat",
        "+.character.ai", "+.pi.ai", "+.you.com", "+.genspark.ai",
        "+.runwayml.com", "+.ideogram.ai", "+.leonardo.ai", "+.lumalabs.ai", "+.pika.art", "+.suno.com",
        "+.udio.com", "+.krea.ai", "+.heygen.com", "+.synthesia.io", "+.gamma.app",
        "firefly.adobe.com", "firefly-api.adobe.io",
        "+.together.ai", "api.together.xyz", "+.fireworks.ai", "+.replicate.com", "+.replicate.delivery",
        "+.fal.ai", "+.fal.run", "+.fal.media", "+.stability.ai"
    ]),
    "github-domains": inline([
        "+.github.com", "+.githubusercontent.com", "+.githubassets.com", "+.github.io", "+.github.dev", "+.ghcr.io"
    ]),
    "ibkr-domains": inline([
        "+.interactivebrokers.com", "+.ibkr.com", "+.ibkr.co.uk", "+.interactivebrokers.com.hk",
        "+.interactivebrokers.com.sg", "+.interactivebrokers.co.uk", "+.interactivebrokers.ie",
        "+.interactivebrokers.ca", "+.interactivebrokers.com.au", "+.interactivebrokers.co.jp",
        "+.interactivebrokers.co.in", "+.ibllc.com", "+.ibllc.com.cn"
    ]),
    "schwab-domains": inline(["+.schwab.com", "+.thinkorswim.com"]),

    // MetaCubeX geosite
    "bahamut-mrs": geosite("bahamut-mrs", "bahamut"),
    "tiktok-mrs": geosite("tiktok-mrs", "tiktok"),
    "netflix-mrs": geosite("netflix-mrs", "netflix"),
    "gitlab": geosite("gitlab"),
    "aws": geosite("aws"),
    "azure": geosite("azure"),
    "digitalocean": geosite("digitalocean"),
    "heroku": geosite("heroku"),
    "dropbox": geosite("dropbox"),
    "category-dev": geosite("category-dev"),
    "category-porn": geosite("category-porn"),
    "category-speedtest": geosite("category-speedtest"),
    "category-ads-all": geosite("category-ads-all"),
    "category-ai-chat-!cn": geosite("category-ai-chat-!cn"),
    "youtube": geosite("youtube"),
    "google-mrs": geosite("google-mrs", "google"),
    "telegram-mrs": geosite("telegram-mrs", "telegram"),
    "whatsapp": geosite("whatsapp"),
    "cloudflare": geosite("cloudflare"),
    "microsoft-mrs": geosite("microsoft-mrs", "microsoft"),
    "apple-mrs": geosite("apple-mrs", "apple"),
    "facebook": geosite("facebook"),
    "instagram": geosite("instagram"),
    "twitter": geosite("twitter"),
    "linkedin": geosite("linkedin"),
    "hulu": geosite("hulu"),
    "disney": geosite("disney"),
    "hbo": geosite("hbo"),
    "amazon": geosite("amazon"),
    "steam": geosite("steam"),
    "epicgames": geosite("epicgames"),
    "ea": geosite("ea"),
    "ubisoft": geosite("ubisoft"),
    "blizzard": geosite("blizzard"),
    "coursera": geosite("coursera"),
    "edx": geosite("edx"),
    "udemy": geosite("udemy"),
    "khanacademy": geosite("khanacademy"),
    "category-scholar-!cn": geosite("category-scholar-!cn"),
    "paypal": geosite("paypal"),
    "visa": geosite("visa"),
    "mastercard": geosite("mastercard"),
    "stripe": geosite("stripe"),
    "wise": geosite("wise"),
    "geolocation-!cn": geosite("geolocation-!cn"),
    "geolocation-cn": geosite("geolocation-cn"),
    "openai-mrs": geosite("openai-mrs", "openai"),
    "anthropic-mrs": geosite("anthropic-mrs", "anthropic"),
    "onedrive-mrs": geosite("onedrive-mrs", "onedrive"),
    // MetaCubeX geoip
    "private-mrs": geoip("private-mrs", "private"),
    "cn-mrs": geoip("cn-mrs", "cn"),

    // 广告
    "ByteDanceAd": {
        type: "http", format: "text", behavior: "classical", interval: 86400,
        url: "https://raw.githubusercontent.com/henrysha1989/shadowrocket-adr-rules/clash-ios/mihomo/bytedance-ad.list",
        path: "./ruleset/ByteDanceAd.list"
    },
    "BanAD": {
        type: "http", format: "text", behavior: "classical", interval: 86400,
        url: "https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/BanAD.list",
        path: "./ruleset/BanAD.list"
    },
    "AntiAd": {
        type: "http", format: "yaml", behavior: "domain", interval: 86400,
        url: "https://raw.githubusercontent.com/privacy-protection-tools/anti-AD/master/anti-ad-clash.yaml",
        path: "./ruleset/anti-ad-clash.yaml"
    },
    "SukkaReject": {
        type: "http", format: "text", behavior: "classical", interval: 86400,
        url: "https://ruleset.skk.moe/Clash/non_ip/reject.txt",
        path: "./ruleset/skk-reject.txt"
    },

    // blackmatrix7
    "applemusic": b7("applemusic", "AppleMusic"),
    "discord": b7("discord", "Discord"),
    "wikipedia": b7("wikipedia", "Wikipedia"),
    "reddit": b7("reddit", "Reddit"),

    // Sukka
    "StaticResources": {
        type: "http", behavior: "domain", format: "text", interval: 86400,
        url: "https://ruleset.skk.moe/Clash/domainset/cdn.txt", path: "./ruleset/StaticResources.txt"
    },
    "CDNResources": {
        type: "http", behavior: "classical", format: "text", interval: 86400,
        url: "https://ruleset.skk.moe/Clash/non_ip/cdn.txt", path: "./ruleset/CDNResources.txt"
    },

    // Loyalsoldier
    "reject": loyal("reject"),
    "icloud": loyal("icloud"),
    "apple": loyal("apple"),
    "proxy": loyal("proxy"),
    "direct": loyal("direct"),
    "private": loyal("private"),
    "gfw": loyal("gfw"),
    "tld-not-cn": loyal("tld-not-cn"),
    "cncidr": loyal("cncidr", "ipcidr"),
    "lancidr": loyal("lancidr", "ipcidr"),
    "applications": loyal("applications", "classical")
};

const initialRules = [
    ...(blockStun ? [
        "DOMAIN-KEYWORD,stun,REJECT",
        "DST-PORT,3478,REJECT",
        "DST-PORT,5349,REJECT"
    ] : [])
];

function buildAIRules(allowISPUDP) {
    const targets = [
        // 常用核心域名使用本地规则兜底，避免远程规则未覆盖时落入普通分流。
        ["DOMAIN-SUFFIX,chatgpt.com", "ChatGPT"],
        ["DOMAIN-SUFFIX,openai.com", "ChatGPT"],
        ["DOMAIN-SUFFIX,oaistatic.com", "ChatGPT"],
        ["DOMAIN-SUFFIX,oaiusercontent.com", "ChatGPT"],
        ["DOMAIN-SUFFIX,claude.ai", "Claude"],
        ["DOMAIN-SUFFIX,claude.com", "Claude"],
        ["DOMAIN-SUFFIX,anthropic.com", "Claude"],
        ["DOMAIN-SUFFIX,gemini.google.com", "AI服务"],
        ["DOMAIN-SUFFIX,aistudio.google.com", "AI服务"],
        ["DOMAIN,generativelanguage.googleapis.com", "AI服务"],
        ["DOMAIN-SUFFIX,muse.ai", "AI服务"],
        ["DOMAIN-SUFFIX,meta.ai", "AI服务"],
        ["DOMAIN-SUFFIX,meta.com", "AI服务"],
        ["RULE-SET,openai-mrs", "ChatGPT"],
        ["RULE-SET,anthropic-mrs", "Claude"],
        ["DOMAIN-KEYWORD,nexus-websocket-", "Claude"],
        ["RULE-SET,category-ai-chat-!cn", "AI服务"],
        ["RULE-SET,overseas-ai-extra", "AI服务"]
    ];
    const result = [];
    for (const [condition, group] of targets) {
        const allowed = allowISPUDP ? condition : `AND,((NETWORK,TCP),(${condition}))`;
        result.push(`${allowed},${group}`);
        // 兜底拒绝不支持 UDP 的出站，避免跳过后落入通用代理或直连。
        result.push(`${condition},REJECT`);
    }
    return result;
}

const safetyAndSSHRules = [
    // -------- 广告与隐私拦截 --------
    "RULE-SET,category-ads-all,广告拦截",
    "RULE-SET,reject,广告拦截",
    "RULE-SET,ByteDanceAd,广告拦截",
    "RULE-SET,BanAD,广告拦截",
    "RULE-SET,AntiAd,广告拦截",
    "RULE-SET,SukkaReject,广告拦截",
    "DOMAIN-KEYWORD,pangolin,广告拦截",
    "DOMAIN-SUFFIX,pglstatp-toutiao.com,广告拦截",
    "DOMAIN-SUFFIX,pglstatp-toutiao-b.com,广告拦截",
    "DOMAIN-KEYWORD,-ad-sign.byteimg.com,广告拦截",
    "DOMAIN-SUFFIX,zlink.ugsdk.cn,广告拦截",
    "DOMAIN-REGEX,^ads[0-9]+-normal\\.zijieapi\\.com$,广告拦截",

    // 谷歌服务不走默认直连的 SSH 组。
    "AND,((NETWORK,TCP),(DST-PORT,22),(NOT,((RULE-SET,google-mrs)))),SSH(22端口)"
];

const serviceRules = [
    // -------- 券商服务 --------
    "RULE-SET,ibkr-domains,盈透服务",
    "RULE-SET,schwab-domains,嘉信服务",

    ...buildAppRules(mobileServices),
    "GEOSITE,SPOTIFY,音乐服务",
    "GEOSITE,SPOTIFY,REJECT",

    // -------- 开发服务 --------
    "RULE-SET,category-dev,开发服务",
    "RULE-SET,github-domains,开发服务",
    "RULE-SET,gitlab,开发服务",
    "RULE-SET,aws,开发服务",
    "RULE-SET,azure,开发服务",
    "RULE-SET,digitalocean,开发服务",
    "RULE-SET,heroku,开发服务",
    "RULE-SET,wikipedia,选择节点",
    "RULE-SET,amazon,海外购物",
    "RULE-SET,amazon,REJECT",

    // -------- 系统与生态 --------
    "RULE-SET,google-mrs,谷歌服务",
    "RULE-SET,google-mrs,REJECT",
    "RULE-SET,microsoft-mrs,微软服务",
    "RULE-SET,apple-mrs,苹果服务",
    "RULE-SET,icloud,苹果服务",
    "RULE-SET,apple,苹果服务"
];

const generalRules = [
    // -------- 应用、内网与国内直连 --------
    // 注意：private-mrs / cn-mrs 刻意不加 no-resolve，与原脚本保持一致。
    // 这样未命中的域名会先经代理 DoH 解析再比对 IP 段，DNS 泄漏检测表现和原脚本相同
    "RULE-SET,applications,直连",
    "RULE-SET,private-mrs,直连",
    "RULE-SET,private,直连",
    "RULE-SET,geolocation-cn,直连",
    "RULE-SET,cn-mrs,直连",
    "RULE-SET,direct,直连",

    // 业务、内网及国内直连优先。Cloudflare 仅按域名分类，共享 IP 不能区分客户站点。
    "RULE-SET,cloudflare,静态资源",
    "RULE-SET,StaticResources,静态资源",
    "RULE-SET,CDNResources,静态资源",

    // -------- 代理与 IP 兜底 --------
    "RULE-SET,proxy,选择节点",
    "RULE-SET,gfw,选择节点",
    "RULE-SET,tld-not-cn,选择节点",
    "RULE-SET,geolocation-!cn,选择节点",
    "GEOSITE,GFW,选择节点",
    "GEOIP,TELEGRAM,即时通讯,no-resolve",
    "GEOIP,TELEGRAM,REJECT,no-resolve",
    "GEOIP,NETFLIX,影视服务,no-resolve",
    "GEOIP,NETFLIX,REJECT,no-resolve",
    "RULE-SET,cncidr,直连,no-resolve",
    "RULE-SET,lancidr,直连,no-resolve",
    "MATCH,选择节点"
];

// ===================== 嗅探 / DNS / GEO =====================
const snifferConfig = {
    "enable": true,
    "force-dns-mapping": true,
    "override-destination": false,
    "sniff": {
        "TLS": {"ports": [443, 8443]},
        "HTTP": {"ports": [80, 8080, 8880]},
        "QUIC": {"ports": [443, 8443]}
    },
    // 修复：原来写的 "Mijia Cloud" 不是域名，无效
    "skip-domain": ["dlg.io.mi.com", "+.push.apple.com"]
};

const bootstrapDns = ["tls://223.5.5.5"];


const baseDnsConfig = {
    "enable": true,
    "ipv6": ipv6Enabled,
    "prefer-h3": false,
    "enhanced-mode": "redir-host",
    "default-nameserver": bootstrapDns,
    "nameserver": [
        "https://1.1.1.1/dns-query#选择节点",
        "https://8.8.8.8/dns-query#选择节点"
    ],
    "proxy-server-nameserver": bootstrapDns
};

const dnsConfig2 = {
    ...baseDnsConfig,
    "enhanced-mode": "fake-ip",
    "fake-ip-filter": [
        "geosite:private",
        "geosite:connectivity-check",
        "geosite:cn",
        "dlg.io.mi.com",      // 修复：原来 fake-ip-filter 写成 dig.io.mi.com，与嗅探跳过的 dlg 不一致
        "localhost.ptlogin2.qq.com",
        "*.icloud.com",
        "*.stun.*.*",
        "*.stun.*.*.*"
    ]
};

function buildDns(input, ipv6) {
    const defaults = fakeIPEnabled ? dnsConfig2 : baseDnsConfig;
    const dns = {...input, ...defaults, ipv6};
    if (fakeIPEnabled) {
        // 白名单和 rule 模式的规则语义不同，保留用户原表；默认黑名单可以合并。
        const mode = input["fake-ip-filter-mode"] || "blacklist";
        dns["fake-ip-filter"] = mode === "blacklist"
            ? [...new Set([...(input["fake-ip-filter"] || []), ...defaults["fake-ip-filter"]])]
            : (input["fake-ip-filter"] || []);
    }
    return dns;
}

function buildSniffer(input) {
    return {
        ...input, ...snifferConfig,
        sniff: {...snifferConfig.sniff, ...input.sniff},
        "skip-domain": [...new Set([...(input["skip-domain"] || []), ...snifferConfig["skip-domain"]])]
    };
}

/**
 * 在内置出口约束之后保留独立组、域名和规则源，并维护订阅原有代理链。
 *
 * @param {Object} config 含原订阅规则的配置
 * @param {Array} proxyGroups 已生成的分流策略组
 * @param {boolean} allowISPUDP 是否允许受信 ISP 承载 UDP
 * @param {Function} renameNode 查询订阅节点最终名称的函数
 * @param {Object|null} injectedISP 本次注入的落地节点
 * @param {Array} providerNames 原始代理集合名称
 * @return {Object} 合并后的规则、规则集合和策略组
 * @author leihj
 * @since 2026/12/01 20:25
 */
// Concord 严格校验：剥离 Mihomo 专有字段，避免未知键告警
const concordStrippedGroupKeys = ["empty-fallback", managedGroupKey];
const concordStrippedSmartKeys = ["uselightgbm", "collectdata", "sample-rate", "prefer-asn"];

function mergeRouting(config, proxyGroups, allowISPUDP, renameNode, injectedISP, providerNames) {
    if (!isConcord) {
        for (const g of proxyGroups) g[managedGroupKey] = true;
    }
    const generatedMap = new Map(proxyGroups.map(g => [g.name, g]));
    const generated = new Set(generatedMap.keys());
    const nodeNames = new Set(config.proxies.map(p => p.name));
    const source = config["proxy-groups"] || [];
    const byName = new Map(source.map(g => [g.name, g]));
    const occupied = new Set([...generated, ...nodeNames, ...byName.keys()]);
    const aliases = new Map();
    const visited = new Set();
    const isManagedGroup = g => {
        const current = generatedMap.get(g.name);
        if (!current) return false;
        if (g[managedGroupKey]) return true;
        return isConcord && current.type === g.type && current.icon === g.icon;
    };
    // 订阅节点引用的同名旧组必须保留其成员，否则可能改走生成的组，甚至引用自身。
    const pending = config.proxies.filter(p => p !== injectedISP).map(p => p["dialer-proxy"]);
    for (const name of providerNames) {
        const p = config["proxy-providers"][name];
        pending.push(p.proxy, p["dialer-proxy"], p.override?.["dialer-proxy"]);
        if (Array.isArray(p.payload)) {
            for (const node of p.payload) pending.push(node?.["dialer-proxy"]);
        }
    }
    for (const p of Object.values(config["rule-providers"] || {})) pending.push(p.proxy);
    while (pending.length) {
        const name = pending.pop();
        const g = byName.get(name);
        if (!g || visited.has(name)) continue;
        visited.add(name);
        // 重复覆写时，复用当前生成的策略组；仅给真实的订阅旧组建立别名。
        if (isManagedGroup(g)) continue;
        if (generated.has(name)) {
            const label = "订阅 · " + name;
            let alias = label;
            for (let n = 2; occupied.has(alias); n++) alias = label + " " + n;
            aliases.set(name, alias);
            occupied.add(alias);
        }
        pending.push(...(g.proxies || []));
    }
    const rename = name => aliases.get(name) || renameNode(name);
    for (const p of config.proxies) {
        if (p !== injectedISP && aliases.has(p["dialer-proxy"])) p["dialer-proxy"] = aliases.get(p["dialer-proxy"]);
    }
    if (config["proxy-providers"] && aliases.size) {
        for (const [name, provider] of Object.entries(config["proxy-providers"])) {
            config["proxy-providers"][name] = remapProvider(provider, rename);
        }
    }
    const customGroups = source.filter(g => g.name !== manualAIGroup && (!isManagedGroup(g) || visited.has(g.name))
        && (!generated.has(g.name) || aliases.has(g.name)));
    const customNames = new Set(customGroups.map(g => aliases.get(g.name) || g.name));
    for (const group of customGroups) {
        const copy = {...group, name: aliases.get(group.name) || group.name};
        if (isConcord) {
            for (const key of concordStrippedGroupKeys) delete copy[key];
            if (copy.type === "smart") {
                for (const key of concordStrippedSmartKeys) delete copy[key];
            }
        }
        if (Array.isArray(group.proxies)) copy.proxies = group.proxies.map(rename);
        if (group["default-selected"]) copy["default-selected"] = rename(group["default-selected"]);
        if (!isConcord && group["empty-fallback"]) copy["empty-fallback"] = rename(group["empty-fallback"]);
        if ((copy["include-all"] || copy["include-all-providers"]) &&
            Object.keys(config["proxy-providers"] || {}).length > providerNames.length) {
            if (copy["include-all"]) copy["include-all-proxies"] = true;
            delete copy["include-all"];
            delete copy["include-all-providers"];
            copy.use = [...providerNames];
        }
        proxyGroups.push(copy);
    }

    const incomingProviders = Object.entries(config["rule-providers"] || {}).map(([name, provider]) =>
        [name, provider.proxy ? {...provider, proxy: rename(provider.proxy)} : provider]);
    const providers = {...Object.fromEntries(incomingProviders), ...ruleProviders};
    // 钱包规则先于导入的指定域名 / IP / 扩展规则集，防止接口被旧直连规则抢走。
    // 港台影视的包名规则须排在广告拦截之前：红果启动时广告 SDK 请求被 REJECT 会卡启动页。
    const guard = [...initialRules, ...buildAIRules(allowISPUDP),
        ...buildAppRules(mobileServices.filter(service => service.key === "app-hktw-video")),
        ...safetyAndSSHRules,
        ...buildAppRules(walletServices), "RULE-SET,wise,Wise", "RULE-SET,wise,REJECT"];
    const owned = new Set([...guard, ...serviceRules, ...generalRules, ...buildAIRules(!allowISPUDP),
        "DOMAIN-KEYWORD,stun,REJECT", "DST-PORT,3478,REJECT", "DST-PORT,5349,REJECT"]);
    const specific = [];
    const fallback = [];
    for (const entry of config.rules || []) {
        if (typeof entry !== "string" || owned.has(entry)) continue;
        const parts = entry.split(",").map(s => s.trim());
        const kind = parts[0].toUpperCase();
        if (kind === "MATCH" || kind === "FINAL" || parts.length < 3) continue;
        let pos = parts.length - 1;
        while (pos > 1 && /^(?:no-resolve|src)$/i.test(parts[pos])) pos--;
        const target = rename(parts[pos]);
        const extraSet = kind === "RULE-SET" && Object.prototype.hasOwnProperty.call(providers, parts[1])
            && !Object.prototype.hasOwnProperty.call(ruleProviders, parts[1]);
        const domainRule = ["DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-WILDCARD"].includes(kind);
        const ipRule = (kind === "IP-CIDR" || kind === "IP-CIDR6") && !parts[1].endsWith("/0");
        const customTarget = customNames.has(target) || nodeNames.has(target);
        if (!customTarget && !extraSet && !((domainRule || ipRule) && ["DIRECT", "REJECT", "REJECT-DROP"].includes(target))) continue;
        parts[pos] = target;
        const normalized = parts.join(",");
        if (domainRule || ipRule || extraSet) specific.push(normalized);
        else fallback.push(normalized);
    }
    // 业务规则优先于旧订阅的直连例外，避免指定出口被覆盖。
    const rules = [...guard, ...serviceRules, ...specific, ...generalRules.slice(0, -1), ...fallback, "MATCH,选择节点"];
    return {rules: [...new Set(rules)], "rule-providers": providers, "proxy-groups": proxyGroups};
}

const geoxURL = {
    "geoip": "https://cdn.jsdelivr.net/gh/Loyalsoldier/v2ray-rules-dat@release/geoip.dat",
    "geosite": "https://cdn.jsdelivr.net/gh/Loyalsoldier/v2ray-rules-dat@release/geosite.dat",
    "mmdb": "https://cdn.jsdelivr.net/gh/Loyalsoldier/geoip@release/Country.mmdb",
    "asn": "https://cdn.jsdelivr.net/gh/Loyalsoldier/geoip@release/GeoLite2-ASN.mmdb"
};

// ===================== 工具函数 =====================
const frontProviderPrefix = "ISP 前置订阅 · ";
const frontProviderSourceKey = "x-isp-front-source";

function remapProvider(source, rename) {
    const copy = {...source};
    if (copy.proxy) copy.proxy = rename(copy.proxy);
    if (copy["dialer-proxy"]) copy["dialer-proxy"] = rename(copy["dialer-proxy"]);
    if (copy.override?.["dialer-proxy"]) {
        copy.override = {...copy.override, "dialer-proxy": rename(copy.override["dialer-proxy"])};
    }
    if (Array.isArray(copy.payload)) copy.payload = copy.payload.map(p =>
        p?.["dialer-proxy"] ? {...p, "dialer-proxy": rename(p["dialer-proxy"])} : p);
    return copy;
}

function isFrontProvider(name, provider) {
    return name.startsWith(frontProviderPrefix) && (isConcord || typeof provider?.[frontProviderSourceKey] === "string");
}

function frontProviderCandidates(config, originalProviderNames, excludedNames = []) {
    const providers = {...config["proxy-providers"]};
    const originalNames = originalProviderNames.filter(name => providers[name] && !isFrontProvider(name, providers[name]));
    for (const [name, provider] of Object.entries(providers)) {
        if (isFrontProvider(name, provider)) delete providers[name];
    }
    const occupied = new Set([...Object.keys(providers), ...excludedNames]);
    const usedIds = new Set();
    const paths = new Set(Object.values(providers)
        .filter(provider => typeof provider.path === "string")
        .map(provider => provider.path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase()));
    const result = [];
    for (const sourceName of originalNames) {
        const source = providers[sourceName];
        if (!["http", "file", "inline"].includes(source.type)) continue;
        const baseName = frontProviderPrefix + sourceName;
        let name = baseName;
        for (let i = 2; occupied.has(name); i++) name = baseName + " " + i;
        occupied.add(name);

        // 用稳定短标识区分副本节点及 HTTP 缓存，不把订阅地址或凭据写入名称。
        let hash = 2166136261;
        for (let i = 0; i < sourceName.length; i++) hash = Math.imul(hash ^ sourceName.charCodeAt(i), 16777619);
        const baseId = (hash >>> 0).toString(16);
        let id = baseId;
        const sourcePath = (source.path || "").replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
        const nestedHTTP = source.type === "http" && sourcePath.includes("/");
        const cachePrefix = nestedHTTP ? "isp-front-copy-" : "isp-front-source-";
        const pathOccupied = id => {
            const path = cachePrefix + id + ".yaml";
            return source.type === "http" && path !== sourcePath && paths.has(path);
        };
        for (let i = 2; usedIds.has(id) || pathOccupied(id); i++) {
            id = baseId + "-" + i;
        }
        usedIds.add(id);

        const override = {...(source.override || {})};
        // 根目录缓存由原 HTTP provider 下载，file 副本监听首次创建及更新。
        // 显式多级路径的父目录可能尚未创建：此时 Windows 的 file 监听不会重试。
        const sharedPath = source.path || "./isp-front-source-" + id + ".yaml";
        if (source.type === "http" && !source.path) providers[sourceName] = {...source, path: sharedPath};
        const mirror = {...source};
        if (source.type === "http") {
            if (nestedHTTP) {
                mirror.path = "./isp-front-copy-" + id + ".yaml";
            } else {
                mirror.type = "file";
                mirror.path = sharedPath;
            }
        }
        if (isConcord) {
            // Concord 不支持 Mihomo 专有的 override-expr，改用标准 additional-suffix；
            // 内联集合直接在 JS 侧排除已有非 DIRECT 前置的节点，防止形成代理链循环。
            delete override["override-expr"];
            delete override["dialer-proxy"];
            delete mirror["dialer-proxy"];
            override["additional-suffix"] = (override["additional-suffix"] || "") + " [前置-" + id + "]";
            if (source.type === "inline" && Array.isArray(source.payload)) {
                mirror.payload = source.payload
                    .filter(node => !node?.["dialer-proxy"] || node["dialer-proxy"] === "DIRECT")
                    .map(node => {
                        const clean = {...node};
                        delete clean["dialer-proxy"];
                        return clean;
                    });
            }
            providers[name] = {...mirror, override};
        } else {
            const expressions = override["override-expr"] || [];
            providers[name] = {
                ...mirror,
                [frontProviderSourceKey]: sourceName,
                override: {
                    ...override,
                    "override-expr": [
                        ...expressions,
                        '(select((."dialer-proxy" // "") != "" and (."dialer-proxy" // "") != "DIRECT") | .type) = "reject"',
                        'del(."dialer-proxy")',
                        '.name += " [前置-' + id + ']"'
                    ]
                }
            };
        }
        result.push(name);
    }
    config["proxy-providers"] = providers;
    return result;
}

const reservedNodeNames = new Set([
    "DIRECT", "REJECT", "REJECT-DROP", "PASS", "PASS-RULE", "COMPATIBLE", "GLOBAL", "DNS",
    "前置代理", "落地节点", "延迟自动", "选择节点", "手动选择", "故障转移",
    "负载均衡(散列)", "负载均衡(轮询)", "高倍率节点", "低倍率节点", manualAIGroup,
    "静态资源", "ChatGPT", "Claude", "AI服务", "盈透服务", "嘉信服务", "开发服务",
    "媒体服务", "SSH(22端口)", "谷歌服务", "苹果服务", "微软服务", "直连", "广告拦截",
    ...mobileServices.map(service => service.name),
    ...walletServices.map(service => service.name),
    ...Object.keys(countriesMeta).map(name => name + "节点"), "其他节点"
]);
const builtinNames = new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "PASS-RULE", "COMPATIBLE", "GLOBAL", "DNS"]);
const nonTransportTypes = ["direct", "reject", "rejectdrop", "reject-drop", "pass", "passrule", "pass-rule", "compatible", "dns"];
const nonTransportSet = new Set(nonTransportTypes);
const ordinaryExclusions = [nonProxyKeywordSource, leadingTrafficInfoSource, "(?:^|[^A-Za-z])FRP(?:$|[^A-Za-z])"];
function addFlagToName(name) {
    if (!name || existingFlagRegex.test(name)) return name;
    const match = flagCompiledRegex.find(item => item.regex.test(name));
    return match ? match.flag + " " + name : name;
}
/**
 * 单遍分类（提速版核心）：
 * 原版 buildProxyGroups 对每个策略组各跑一遍全部节点：44 个地区组每次都用
 * regionCondition 的否定前瞻正则逐字回溯，高/低倍率组又各跑一遍倍率前瞻，
 * 3586 节点约 35 万次重型正则测试，FlClash 的 JS 引擎直接超时中断。
 * 这里一次循环算出每个节点后续全部 candidates 调用所需的判定，各组只查结果：
 * - 地区：与 regionCondition 等价——有旗时取元数据顺序最早的旗所属地区
 *   （旗优先于地名，且不看更早的旗）；无旗时取顺序第一个匹配的地区正则；
 *   两者都没有则为 -1（对应 countryMatchSource 不匹配，即“其他节点”口径）。
 * - 倍率：数值优先于关键字（与 costPattern 一致）：标了倍率数值只看数值
 *   （<1 低倍率、>1 高倍率、=1 两者皆非），没标数值才看关键字；0.5x 与 2x
 *   并存时低/高各按数值独立判定。
 * - exOrdinary：ordinaryExclusions 三项（信息关键字、流量前缀、FRP）任一命中。
 * - exFrontName：名字命中前置排除（FRP 组节点名，可带一个“ [前置-xxx]”后缀）。
 * - isLanding：命中落地关键字（家宽/落地/Starlink 等）。
 */
const frontSuffixRegex = / \[前置-[a-f0-9-]+\]$/;
function classifyNodeMeta(proxy, frontExcluded, injectedISP) {
    const name = proxy.name || "";
    // 地区：先看旗（取元数据顺序最早的旗），无旗再按顺序匹配地区正则
    let region = -1;
    if (existingFlagRegex.test(name)) {
        const hits = name.match(allFlagsRegex);
        if (hits) {
            let best = Infinity;
            for (const flag of hits) {
                const idx = flagToIndex.get(flag);
                if (idx !== undefined && idx < best) best = idx;
            }
            if (best !== Infinity) region = best;
        }
    }
    if (region === -1) {
        for (let j = 0; j < flagCompiledRegex.length; j++) {
            if (flagCompiledRegex[j].regex.test(name)) { region = j; break; }
        }
    }
    // 倍率：数值优先于关键字（与 costPattern 逐项等价）
    let isLow = false;
    let isHigh = false;
    if (multiplierCharRegex.test(name)) {
        const lowNum = lowNumericRegex.test(name);
        const highNum = highNumericRegex.test(name);
        // 数值倍率存在时关键字不再参与判定；低/高数值各独立判定
        const hasAnyNum = lowNum || highNum || anyNumericRegex.test(name);
        isLow = lowNum || (!hasAnyNum && lowKeywordRegex.test(name));
        isHigh = highNum || (!hasAnyNum && highKeywordRegex.test(name));
    } else {
        isLow = lowKeywordRegex.test(name);
        isHigh = highKeywordRegex.test(name);
    }
    // 前置排除：名字本身在 FRP 组里，或去掉一个“ [前置-xxx]”后缀后在 FRP 组里
    // （无 FRP 组时直接跳过，避免每个节点多一次 exec）
    let exFrontName = frontExcluded.has(name);
    if (!exFrontName && frontExcluded.size) {
        const suffix = frontSuffixRegex.exec(name);
        if (suffix) exFrontName = frontExcluded.has(name.slice(0, suffix.index));
    }
    return {
        region,
        isLow,
        isHigh,
        isLanding: ispRegex.test(name),
        isISP: proxy === injectedISP || ispOnlyRegex.test(name),
        exOrdinary: nonProxyKeywordRegex.test(name) || leadingTrafficInfoRegex.test(name) || frpKeywordRegex.test(name),
        exFrontName,
        transport: !nonTransportSet.has(String(proxy.type).toLowerCase()),
        frontOk: (!proxy["dialer-proxy"] || proxy["dialer-proxy"] === "DIRECT") && !frontExcluded.has(name)
    };
}

function regionCondition(country, index) {
    // 地区标志优先于转发线路中出现的地名；无标志的混合名称按元数据顺序只归入一组。
    const meta = countriesMeta[country];
    const earlier = countryOrder.slice(0, index).map(key => normalizeCountryPattern(countriesMeta[key].pattern));
    const anyFlag = Object.values(countriesMeta).map(m => m.flag).join("|");
    const noEarlier = earlier.length ? "(?!.*(?:" + earlier.join("|") + "))" : "";
    const earlierFlags = countryOrder.slice(0, index).map(key => countriesMeta[key].flag);
    const noEarlierFlag = earlierFlags.length ? "(?!.*(?:" + earlierFlags.join("|") + "))" : "";
    return "^(?:" + noEarlierFlag + ".*" + meta.flag + "|(?!.*(?:" + anyFlag + "))" + noEarlier + ".*(?:" +
        normalizeCountryPattern(meta.pattern) + "))";
}
function buildProxyGroups(config, landingOn, ordinaryProviders, frontProviderNames, frontExcluded, injectedISP) {
    const nodes = config.proxies || [];
    const pick = (name, icon, proxies, providers = {}) => ({name, icon, type:"select", proxies, ...providers});
    const excludedNames = [...frontExcluded].map(name => name.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, "\\$&"));
    const sharedExclusions = [...ordinaryExclusions];
    if (excludedNames.length) sharedExclusions.push("^(?:" + excludedNames.join("|") + ")(?: \\[前置-[a-f0-9-]+\\])?$");
    // 自动分组保留 VPS，避免主动测速或自动切换到付费 ISP。自定义 ISP 名称按实际注入名称识别。
    const ispExclusions = [ispOnlySource];
    if (injectedISP) ispExclusions.push("^" + injectedISP.name.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, "\\$&") + "$");
    const normalExclusions = [...sharedExclusions, ...ispExclusions];
    // 提速：一次循环算出每个节点后续全部 candidates 调用所需的判定（见 classifyNodeMeta），
    // 各组只查预计算结果，不再对每个节点反复跑地区/倍率前瞻正则。
    // 排除谓词与传给内核的 filter / exclude-filter 字符串口径一致。
    const nodeMeta = nodes.map(p => classifyNodeMeta(p, frontExcluded, injectedISP));
    const exShared = m => m.exOrdinary || m.exFrontName;
    const frontBlocked = new RegExp(frontBlockedSource, "i");
    const exNormal = m => exShared(m) || m.isISP;
    const exRegion = m => exNormal(m) || m.isLow;
    const exOther = m => exRegion(m) || m.region !== -1;
    const test = {url:"https://cp.cloudflare.com/generate_204", interval:600, lazy:true};
    const auto = {type:"url-test", ...test, tolerance:50};
    function candidates(required, excluded, providers = ordinaryProviders, isFront = false, includeTest = null, excludeTest = null) {
        // 提速：JS 侧过滤用预计算的 includeTest / excludeTest，不再对每个节点跑正则；
        // 传给内核的 filter / exclude-filter 仍用原字符串，内核侧语义不变。
        const include = includeTest ? null : (required ? new RegExp(required, "iu") : null);
        const excludeSource = excluded.map(s => "(?:" + s + ")").join("|");
        const exclude = excludeTest ? null : (excludeSource ? new RegExp(excludeSource, "iu") : null);
        const proxies = nodes.filter((p, i) => {
            const m = nodeMeta[i];
            if (!m.transport) return false;
            if (isFront && (!m.frontOk || frontBlocked.test(p.name))) return false;
            if (includeTest ? !includeTest(m) : (include && !include.test(p.name))) return false;
            if (excludeTest ? excludeTest(m) : (exclude && exclude.test(p.name))) return false;
            return true;
        }).map(p => p.name);
        // Concord 不支持 Mihomo 专有的 empty-fallback，无节点且无集合时直接回落 REJECT。
        const result = isConcord ? {} : {"empty-fallback": "REJECT"};
        if (proxies.length) result.proxies = proxies;
        if (providers.length) {
            result.use = providers;
            if (required) result.filter = "(?i)" + required;
            if (excludeSource) result["exclude-filter"] = "(?i)" + excludeSource;
            result["exclude-type"] = nonTransportTypes.join("|");
        }
        if (!proxies.length && !providers.length) result.proxies = ["REJECT"];
        return result;
    }
    const filtered = [];
    const active = members => Boolean(members.use || members.proxies[0] !== "REJECT");
    function addOptional(name, icon, options, members) {
        if (active(members)) filtered.push({name, icon, ...options, ...members});
    }
    const highMembers = candidates(highCostMatchSource, normalExclusions, undefined, false, m => m.isHigh, exNormal);
    const lowMembers = candidates(lowCostMatchSource, normalExclusions, undefined, false, m => m.isLow, exNormal);
    addOptional("高倍率节点", K+"Rocket.png", auto, highMembers);
    const regions = [];
    const regionExcluded = [...normalExclusions, lowCostMatchSource];
    for (const [index, country] of countryOrder.entries()) {
        const members = candidates(regionCondition(country, index), regionExcluded, undefined, false, m => m.region === index, exRegion);
        if (active(members)) {
            const name = country + "节点";
            filtered.push({name, icon:countriesMeta[country].icon, ...auto, type:loadBalance ? "load-balance" : "url-test", ...members});
            regions.push(name);
        }
    }
    const other = candidates("", [...regionExcluded, countryMatchSource], undefined, false, null, exOther);
    if (active(other)) {
        regions.push("其他节点");
        filtered.push({name:"其他节点", icon:unclassifiedCountryIcon, ...auto, type:loadBalance ? "load-balance" : "url-test", ...other});
    }
    addOptional("低倍率节点", K+"Lab.png", auto, lowMembers);
    const normal = candidates("", normalExclusions, undefined, false, null, exNormal);
    const highGroups = active(highMembers) ? ["高倍率节点"] : [];
    const lowGroups = active(lowMembers) ? ["低倍率节点"] : [];
    // 本地节点直接列出，动态集合通过各组独立的筛选条件加载，避免共享一个落地选择。
    const {proxies: exitNames = [], ...exitProviders} = landingOn
        ? candidates(landingKeywordSource, sharedExclusions, undefined, false, m => m.isLanding, exShared) : {};
    const directChoices = exitNames.filter(name => name !== "REJECT");
    // 普通业务只展开 VPS，ISP 仅供三个 AI 组和谷歌服务独立选择。
    const vpsChoices = directChoices.filter(name => vpsRegex.test(name) && !ispOnlyRegex.test(name) && name !== injectedISP?.name);
    const defaultSelector = ["延迟自动", "故障转移", ...vpsChoices, ...highGroups, ...regions, ...lowGroups, "手动选择", "DIRECT"];
    const defaultProxies = ["选择节点", "延迟自动", ...vpsChoices, ...highGroups, ...regions, ...lowGroups, "手动选择"];
    const vpsProviders = exitProviders.use ? {...exitProviders, filter:"(?i)" + vpsSource,
        "exclude-filter":"(?i)" + normalExclusions.map(s => "(?:" + s + ")").join("|")} : {};
    // 内核也会对显式成员执行类型排除。保留 REJECT，继续过滤直连及其他非代理类型。
    const aiProviders = exitProviders.use ? {...exitProviders,
        "exclude-type":nonTransportTypes.filter(type => type !== "reject").join("|")} : {};
    const googleChoices = [...new Set([vpsChoices[0] || "REJECT", ...directChoices, ...regions, "手动选择", "REJECT"])];
    const aiChoices = [...new Set([injectedISP?.name || "REJECT", ...directChoices, "手动选择", "REJECT"])];
    // 钱包显式选择直连时才放行。动态集合的节点可通过手动选择使用，避免过滤掉内置 DIRECT。
    const walletChoices = [...vpsChoices, ...regions, "REJECT", "手动选择", "DIRECT"];
    // 手动选择只列出实际代理，避免通过负载均衡或直连类型绕过固定出口。
    const manualNames = (normal.proxies || []).filter(name => name !== "REJECT");
    const frontExclusions = [...normalExclusions, frontBlockedSource];
    const allGroups = [
        {name:"延迟自动", icon:K+"Auto.png", ...auto, interval:300, lazy:false, ...normal},
        pick("选择节点", K+"Ingress.png", defaultSelector, vpsProviders),
        {name:"手动选择", icon:K+"Available.png", type:"select", ...normal},
        ...(landingOn ? [
            {name:FRONT_GROUP, icon:K+"Area.png", type:"select", ...candidates("", frontExclusions, frontProviderNames, true, null, exNormal)},
        ] : []),
        {name:"故障转移", icon:K+"Bypass.png", type:"fallback", ...test, lazy:false, ...normal},
        {name:"负载均衡(散列)", icon:KT+"Round_Robin_1.png", type:"load-balance", strategy:"consistent-hashing", ...test, ...normal},
        {name:"负载均衡(轮询)", icon:KT+"Round_Robin.png", type:"load-balance", strategy:"round-robin", ...test, ...normal},
    ];
    const sel = (name, icon, proxies, providers = vpsProviders) => pick(name, icon, proxies, providers);
    // 集合加载前不能保证地区组非空，只默认选用已有实际节点的地区或低倍率组。
    const available = new Set(filtered.filter(g => g.proxies?.length).map(g => g.name));
    const fixedProviders = vpsProviders.use ? {...vpsProviders, "exclude-type":aiProviders["exclude-type"]} : {};
    // LemFi 为英国区账户：有实际英国节点时默认走英国节点组，也可直接钉住某个英国节点；
    // 其余地区组也可手动选，其他钱包仍锁 VPS。
    const ukNodeNames = filtered.find(g => g.name === "英国节点")?.proxies || [];
    const lemfiChoices = [...new Set([
        ...(available.has("英国节点") ? ["英国节点", ...ukNodeNames] : []),
        ...walletChoices,
        ...regions,
    ])];
    const appGroups = mobileServices.map(service => {
        const icon = K + service.icon + ".png";
        if (service.fixed) {
            // 默认出口固定（支付默认香港、其余默认 VPS），但保留地区组可手动切换；
            // 不放延迟自动/故障转移，避免出口国家被自动换掉。
            const first = service.first && available.has(service.first) ? [service.first] : [];
            const choices = [...new Set([...first, ...vpsChoices, ...regions, "手动选择", "REJECT"])];
            return sel(service.name, icon, choices, fixedProviders);
        }
        if (service.prefer === "选择节点") return sel(service.name, icon, [...defaultProxies]);
        const preferred = available.has(service.prefer) ? service.prefer : "延迟自动";
        const choices = [...new Set([preferred, ...defaultProxies.slice(1)])];
        return sel(service.name, icon, choices);
    });
    allGroups.push(
        ...filtered,
        sel("ChatGPT", "https://cdn.jsdelivr.net/gh/powerfullz/override-rules@master/icons/chatgpt.png", [...aiChoices], aiProviders),
        sel("Claude", "https://cdn.jsdelivr.net/gh/lobehub/lobe-icons@master/packages/static-png/dark/claude-color.png", [...aiChoices], aiProviders),
        sel("AI服务", K + "AI.png", [...aiChoices], aiProviders),
        sel("静态资源", K + "Cloudflare.png", defaultProxies),
        sel("开发服务", K + "Proxy.png", defaultProxies),
        // 兼容引用旧媒体组的订阅规则，不占用手机列表位置。
        {...sel("媒体服务", K + "ForeignMedia.png", defaultProxies), hidden:true},
        sel("SSH(22端口)", K + "Server.png", ["直连", ...defaultProxies]),
        sel("谷歌服务", V.replace("flags/", "google.svg"), googleChoices, aiProviders),
        sel("苹果服务", K + "Apple.png", ["直连", ...defaultProxies]),
        sel("微软服务", K + "Microsoft.png", ["直连", ...defaultProxies]),
        pick("直连", K + "Direct.png", ["DIRECT", "选择节点"]),
        pick("广告拦截", K + "AdBlack.png", ["REJECT", "直连"]),
        sel("盈透服务", "https://www.interactivebrokers.com/images/web/favicons/home-screen-icon-128x128.png", [...defaultProxies, "直连"]),
        sel("嘉信服务", "https://www.schwab.com/themes/custom/sch_beacon_retail/favicons/icon_32x32.png", [...defaultProxies, "直连"]),
        ...walletServices.map(service => pick(service.name, walletIcons[service.key],
            service.name === "LemFi" ? [...lemfiChoices] : [...walletChoices])),
        ...appGroups
    );
    // 全局模式复用手动组的节点和集合过滤条件，避免把 ISP 直接暴露给通用出口。
    allGroups.push({...normal, name:"GLOBAL", icon:K+"Global.png", type:"select",
        proxies:[...allGroups.filter(g=>!g.hidden).map(g=>g.name), ...manualNames]});
    return allGroups;
}

// ===================== 入口 =====================
/**
 * 生成规则模式分流配置，按 targetCore 自动适配 Concord（默认）或 Mihomo 内核。
 *
 * @param {Object} config 输入配置
 * @return {Object} 包含订阅节点和分流规则的目标内核配置
 * @throws {Error} 启用组网时目标 IP 无效，或专用节点与订阅重名
 * @author leihj
 * @since 2026/12/01 20:25
 */
function main(config) {
    const tsEnabled = tailscaleSSH.enabled === true;
    const tsIP = String(tailscaleSSH.ip ?? "").trim();
    if (tsEnabled) {
        // 避免误填公网 IP、掩码或规则片段，错误时停止生成，不回落到通用 SSH 规则。
        const parts = tsIP.split(".");
        if (parts.length !== 4 || parts[0] !== "100" || Number(parts[1]) < 64 || Number(parts[1]) > 127 ||
            !parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)) {
            throw new Error("请在 tailscaleSSH.ip 填写有效的 Tailscale IPv4 地址（100.64.0.0/10）");
        }
    }
    const tsNode = {
        name: "Tailscale-SSH",
        type: "tailscale",
        hostname: "flclash-android",
        "state-dir": "./tailscale-ssh",
        ephemeral: false,
        "accept-routes": false
    };
    const tsPrefix = "AND,((NETWORK,TCP),(DST-PORT,22),(IP-CIDR,";
    const tsSuffix = "/32,no-resolve))," + tsNode.name;
    // 重复覆写、关闭或更换 IP 时清除上次生成的专用节点和规则，保留订阅同名项。
    const previous = (config.proxies || []).find(p => p.name === tsNode.name);
    const priorRule = previous && (config.rules || []).find(rule =>
        typeof rule === "string" && rule.startsWith(tsPrefix) && rule.endsWith(tsSuffix));
    if (priorRule && Object.keys(tsNode).every(key => previous[key] === tsNode[key]) &&
        Object.keys(previous).length === Object.keys(tsNode).length) {
        config = {...config, proxies: config.proxies.filter(p => p !== previous),
            rules: config.rules.filter(rule => rule !== priorRule)};
    }
    if (tsEnabled && ((config.proxies || []).some(p => p.name === tsNode.name) ||
        (config["proxy-groups"] || []).some(g => g.name === tsNode.name))) {
        throw new Error("订阅已有同名节点或策略组，请修改 Tailscale-SSH 节点名称");
    }

    const server = String(ispProxy.server ?? "").trim();
    const port = Number(ispProxy.port);
    const validISP = server && ispProxy.type === "socks5" && Number.isInteger(port) && port > 0 && port <= 65535
        && Boolean(ispProxy.username) === Boolean(ispProxy.password);
    const label = String(ispProxy.name || "").trim() || "ISP 落地";
    const landingName = ispRegex.test(label) && !reservedNodeNames.has(label) ? label : label + " (落地)";
    const sourceGroups = config["proxy-groups"] || [];
    const sourceGroupNames = new Set(sourceGroups.map(g=>g.name));
    const baseISPName = addFlagToName(landingName + (ISP_CHAIN ? " (链式)" : ""));
    let ispName = validISP ? baseISPName : null;
    for (let n = 2; ispName && sourceGroupNames.has(ispName); n++) ispName = baseISPName + " " + n;
    const injectedISP = ispName ? {...ispProxy, server, port, name:ispName,
        ...(ISP_CHAIN ? {"dialer-proxy":FRONT_GROUP} : {})} : null;
    const proxies = config.proxies || [];
    const originalNames = new Set(proxies.map(p=>p.name));
    const usedNames = new Set([...reservedNodeNames, ...sourceGroupNames]);
    if (ispName) usedNames.add(ispName);
    const renamedNodes = new Map();
    const nextSuffix = new Map();
    const deduplicatedProxies = [];
    for (const proxy of proxies) {
        if (injectedISP && proxy.name === ispName &&
            Object.keys(proxy).length === Object.keys(injectedISP).length &&
            Object.keys(injectedISP).every(key => proxy[key] === injectedISP[key])) continue;
        const base = proxy.name;
        let name = base;
        if (usedNames.has(name)) {
            let suffix = nextSuffix.get(base) || 2;
            do { name = base + " " + suffix++; } while (usedNames.has(name) || originalNames.has(name));
            nextSuffix.set(base, suffix);
        }
        if (!renamedNodes.has(base)) renamedNodes.set(base, name);
        usedNames.add(name);
        deduplicatedProxies.push({...proxy, name});
    }
    // 引用已存在的组与内置出站时保留其语义；只更新确实重命名的订阅节点。
    function remapSubscriptionProxyName(name) {
        return (sourceGroupNames.has(name) || builtinNames.has(name)) ? name : (renamedNodes.get(name) || name);
    }
    for (const proxy of deduplicatedProxies) {
        if (proxy["dialer-proxy"]) proxy["dialer-proxy"] = remapSubscriptionProxyName(proxy["dialer-proxy"]);
        if (proxy["reality-opts"] && /VPS|DediOne/i.test(proxy.name || "")) {
            proxy["reality-opts"] = {...proxy["reality-opts"], "support-x25519mlkem768": true};
            if (!proxy["client-fingerprint"]) proxy["client-fingerprint"] = "chrome";
        }
    }
    if (injectedISP) deduplicatedProxies.push(injectedISP);
    const originalProviders = Object.fromEntries(Object.entries(config["proxy-providers"] || {})
        .filter(([name, provider]) => !isFrontProvider(name, provider))
        .map(([name, provider]) => [name, remapProvider(provider, remapSubscriptionProxyName)]));
    const providerNames = Object.keys(originalProviders);
    config = {...config, proxies:deduplicatedProxies};
    if (config["proxy-providers"]) config["proxy-providers"] = originalProviders;
    // 远程集合在覆写时无法枚举节点，交给内核按名称筛选。显式关闭时仍保留注入 ISP 所需的前置。
    const knownNodes = deduplicatedProxies.concat(...Object.values(originalProviders)
        .map(provider => Array.isArray(provider.payload) ? provider.payload : []));
    const hasLandingNodes = knownNodes.some(p=>p && !nonTransportSet.has(String(p.type).toLowerCase()) && ispRegex.test(p.name));
    const dynamicProviders = Object.values(originalProviders).some(provider => !Array.isArray(provider.payload));
    const landingOn = Boolean((ispName || (landing ?? (hasLandingNodes || dynamicProviders))) && (providerNames.length || hasLandingNodes));
    const frontExcluded = new Set();
    // 已存在的 FRP 专用策略组可能使用不带 FRP 字样的节点名。
    const frpNames = new Set(sourceGroups.filter(g => /(?:^|[^a-z])FRP(?:$|[^a-z])/i.test(g.name)).map(g=>g.name));
    for (const g of sourceGroups) if (frpNames.has(g.name))
        for (const p of g.proxies || []) if (originalNames.has(p)) frontExcluded.add(remapSubscriptionProxyName(p));
    const frpProviders = new Set(sourceGroups.filter(g => frpNames.has(g.name)).flatMap(g => g.use || []));
    const ordinaryProviders = providerNames.filter(name => !frpProviders.has(name) && !/(?:^|[^a-z])FRP(?:$|[^a-z])/i.test(name));
    const frontProviders = landingOn && ordinaryProviders.length
        ? frontProviderCandidates(config, ordinaryProviders, usedNames) : [];
    const proxyGroups = buildProxyGroups(config, landingOn, ordinaryProviders, frontProviders, frontExcluded, injectedISP);

    const ipv6 = getBoolArg(inArg.ipv6, config.ipv6 ?? config.dns?.ipv6 ?? ipv6Enabled);
    if (fullConfig) config = {
        "mixed-port": 7890,
        "redir-port": 7892,
        "tproxy-port": 7893,
        "routing-mark": 7894,
        "allow-lan": false,
        "unified-delay": true,
        "tcp-concurrent": true,
        "find-process-mode": "strict",
        "log-level": "info",
        ...(isConcord ? {} : {"geodata-loader": "standard"}),
        // 修复：原来是 ":9999" 且开了 allow-lan、无 secret，局域网内任何人都能控制内核
        "external-controller": "127.0.0.1:9999",
        "disable-keep-alive": !keepAliveEnabled,
        ...config
    };

    Object.assign(config, {
        "mode": "rule",
        // 钱包 PROCESS-NAME 规则需要启用进程识别；保留已开启的 always。
        "find-process-mode": config["find-process-mode"] === "always" ? "always" : "strict",
        "ipv6": ipv6,
        "profile": {...config.profile, "store-selected": true},
        ...mergeRouting(config, proxyGroups, Boolean(ispName) && ispProxy.udp === true,
            remapSubscriptionProxyName, injectedISP, providerNames),
        "sniffer": buildSniffer(config.sniffer || {}),
        "dns": buildDns(config.dns || {}, ipv6),
        "geodata-mode": true,
        "geox-url": {...geoxURL, ...config["geox-url"]}
    });

    // Concord / FlClash TUN 启用自动路由时补充 DNS 劫持，保留原严格路由设置。
    if (config.tun?.enable && (config.tun["auto-route"] ?? true)) {
        config.tun = {
            ...config.tun,
            "dns-hijack": [...new Set([
                ...(config.tun["dns-hijack"] || []),
                "any:53",
                "tcp://any:53"
            ])]
        };
    }

    // 原策略组构建完成后再追加专用出站，优先于通用 SSH 和私网直连规则。
    if (tsEnabled) {
        config.proxies.push(tsNode);
        config.rules.unshift(tsPrefix + tsIP + tsSuffix);
    }
    return config;
}
