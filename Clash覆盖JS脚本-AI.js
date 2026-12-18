/**
 * AI 专用覆写。非 AI 流量走「前置节点」手动选定的代理，与链式 ISP 共用前置。
 * 填写下方 ISP 参数，凭据不要提交到公开仓库。未配置时默认拒绝，可手动选 VPS。
 * ISP_CHAIN 默认开启：本机 → 前置节点 → ISP。Sub-Store 可传 #chain=false 关闭链式。
 * 直接选择 VPS 时不经过 ISP。VPS 按名称识别，也可用 VPS_SERVER 指定一个地址。
 * 已保存的客户端选择可能覆盖默认项。未收录的 AI 域名也走「前置节点」。
 */

// ===================== 配置（只改这里） =====================

// ISP 走 VPS 前置还是直连
const ISP_CHAIN = true;

const ispProxy = {
    name: "🇺🇸 美国ISP-落地",
    type: "socks5",
    server: "",          // ISP 的 SOCKS5 地址
    port: 12324,         // 以 IPRoyal 后台显示的 SOCKS5 端口为准
    username: "",
    password: "",
    udp: false           // 服务商明确支持 UDP ASSOCIATE 时可开启
};

// 你的 VPS，脚本按 server 认，不用填 UUID
const VPS_SERVER = "";
const VPS_NAME = "🇺🇸 美国VPS-落地";

// 图标（Koolson Qure）
const K = "https://cdn.jsdelivr.net/gh/Koolson/Qure@master/IconSet/Color/";

const inArg = typeof $arguments !== 'undefined' ? $arguments : {};
function parseBool(v, d) {
    if (v === undefined || v === null || v === "") return d;
    if (typeof v === "boolean") return v;
    const value = String(v).trim().toLowerCase();
    if (value === "true" || value === "1") return true;
    if (value === "false" || value === "0") return false;
    return d;
}
const chainArg = parseBool(inArg.chain, ISP_CHAIN);

// 国内外 AI 规则每天更新。本地补充常用入口和部分编程、图像、音视频平台。
const aiDomains = [
    "openai.com", "chatgpt.com", "oaistatic.com", "oaiusercontent.com", "sora.com",
    "anthropic.com", "claude.ai", "claude.com", "claudeusercontent.com",
    "gemini.google.com", "aistudio.google.com", "ai.google.dev", "notebooklm.google.com",
    "generativelanguage.googleapis.com", "aiplatform.googleapis.com", "labs.google",
    "copilot.microsoft.com", "githubcopilot.com", "copilot-proxy.githubusercontent.com",
    "grok.com", "x.ai", "perplexity.ai", "pplx.ai", "poe.com", "mistral.ai", "meta.ai",
    "openrouter.ai", "huggingface.co", "groq.com", "together.ai", "cohere.com", "replicate.com",
    "cursor.com", "cursor.sh", "cursorapi.com", "windsurf.com", "codeium.com", "trae.ai",
    "augmentcode.com", "v0.dev", "v0.app", "bolt.new", "lovable.dev", "kilo.ai", "kilocode.ai",
    "midjourney.com", "stability.ai", "leonardo.ai", "ideogram.ai", "runwayml.com", "lumalabs.ai",
    "suno.com", "udio.com", "elevenlabs.io", "heygen.com", "fal.ai", "fal.media", "fal.run",
    "deepseek.com", "kimi.com", "moonshot.cn", "moonshot.ai", "doubao.com", "qwen.ai", "qianwen.com",
    "tongyi.aliyun.com", "dashscope.aliyuncs.com", "yuanbao.tencent.com", "yiyan.baidu.com",
    "z.ai", "zhipuai.cn", "chatglm.cn", "bigmodel.cn", "minimax.io", "minimaxi.com", "klingai.com"
];
const vpsPattern = "(?:^|[^A-Za-z])VPS(?=$|[^A-Za-z])|DediOne";
const ispPattern = "(?:^|[^A-Za-z])ISP(?=$|[^A-Za-z])";
const vpsRegex = new RegExp(vpsPattern, "i");
const ispRegex = new RegExp(ispPattern, "i");
const excludedTypes = ["direct", "reject", "rejectdrop", "reject-drop", "pass", "passrule", "pass-rule", "compatible", "dns"];

/**
 * 生成 AI 专用配置。无有效 ISP 时默认拒绝，链式缺少前置时不降级。
 * @param {Object} config Clash 订阅配置，支持顶层节点和代理集合
 * @returns {Object} 包含两个可见选择组、隐藏的全局组及 AI 分流规则的配置
 * @throws {TypeError} 输入配置类型不正确时抛出
 */
function main(config) {
    const server = String(ispProxy.server || "").trim();
    const port = Number(ispProxy.port);
    const validISP = server && ispProxy.type === "socks5" && Number.isInteger(port)
        && port > 0 && port <= 65535 && Boolean(ispProxy.username) === Boolean(ispProxy.password);
    const ispName = ispProxy.name + (chainArg ? " (链式)" : "");
    const proxies = [], vps = [], other = [];
    const used = new Set(["AI", "前置节点", "DIRECT", "REJECT", "REJECT-DROP", "PASS", "PASS-RULE", "GLOBAL", "COMPATIBLE", "DNS", ispName]);
    for (const p of config.proxies || []) {
        // 原订阅的策略组将被移除，不接入依赖旧链路的节点，避免回环和悬空引用。
        if (!p?.name || !p.type || excludedTypes.includes(p.type.toLowerCase()) || ispRegex.test(p.name)
            || p.name === ispName || (p["dialer-proxy"] && p["dialer-proxy"] !== "DIRECT")) continue;
        const byServer = VPS_SERVER && p.server === VPS_SERVER;
        const label = byServer ? VPS_NAME : p.name;
        let name = label;
        for (let i = 2; used.has(name); i++) name = label + " " + i;
        used.add(name);
        const proxy = {...p, name};
        if (proxy["reality-opts"] && /VPS|DediOne/i.test(name)) {
            proxy["reality-opts"] = {...proxy["reality-opts"], "support-x25519mlkem768": true};
            if (!proxy["client-fingerprint"]) proxy["client-fingerprint"] = "chrome";
        }
        proxies.push(proxy);
        if (byServer || vpsRegex.test(name)) vps.push(name);
        else if (!/家宽|家庭宽带|商宽|落地|Starlink|星链/i.test(name)) other.push(name);
    }
    if (validISP) {
        proxies.push({...ispProxy, server, port, name:ispName,
            ...(chainArg ? {"dialer-proxy":"前置节点"} : {})});
    }

    // 两个组分别筛选集合成员。AI 保留内置 REJECT，前置排除 ISP 和已有代理链。
    const providers = {};
    for (const [name, source] of Object.entries(config["proxy-providers"] || {})) {
        const override = source.override || {};
        if (override["dialer-proxy"] && override["dialer-proxy"] !== "DIRECT") continue;
        const guard = '(select((."dialer-proxy" // "") != "" and (."dialer-proxy" // "") != "DIRECT") | .type) = "reject"';
        const expressions = [...new Set([...(override["override-expr"] || []), guard, 'del(."dialer-proxy")'])];
        providers[name] = {...source, override:{...override, "override-expr":expressions}};
    }
    const use = Object.keys(providers);
    const front = [...vps, ...other];
    const groups = [
        {name:"AI", type:"select", icon:K + "AI.png", "empty-fallback":"REJECT",
            proxies:validISP ? [ispName, ...vps, "REJECT"] : ["REJECT", ...vps],
            ...(use.length ? {use, filter:"(?i)^(?!.*(?:" + ispPattern + ")).*(?:" + vpsPattern + ")",
                "exclude-type":excludedTypes.filter(type => type !== "reject").join("|")} : {})},
        {name:"前置节点", type:"select", icon:K + "Ingress.png", "empty-fallback":"REJECT",
            ...(front.length || !use.length ? {proxies:front.length ? front : ["REJECT"]} : {}),
            ...(use.length ? {use, "exclude-filter":"(?i)" + ispPattern + "|^(?!.*(?:" + vpsPattern + ")).*(?:家宽|家庭宽带|商宽|落地|Starlink|星链)",
                "exclude-type":excludedTypes.join("|")} : {})},
        // 显式声明全局组，避免内核自动生成无图标的可见组。默认跟随前置节点。
        {name:"GLOBAL", type:"select", icon:K + "Global.png", hidden:true,
            proxies:["前置节点", "AI", ...proxies.map(p => p.name), "DIRECT", "REJECT"]}
    ];

    const ruleProviders = {"ai-local":{type:"inline", behavior:"domain", payload:aiDomains.map(domain => "+." + domain)}};
    for (const key of ["category-ai-!cn", "category-ai-cn"]) {
        ruleProviders[key] = {type:"http", behavior:"domain", format:"mrs", interval:86400,
            url:"https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/" + key + ".mrs",
            path:"./ruleset/" + key + ".mrs"};
    }
    // 出口不支持 UDP 时内核会继续匹配，分别阻止 AI 改走普通出口和普通流量回退直连。
    const rules = [];
    for (const key of Object.keys(ruleProviders)) rules.push("RULE-SET," + key + ",AI", "RULE-SET," + key + ",REJECT");
    rules.push("MATCH,前置节点", "MATCH,REJECT");
    const dnsServers = ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"];
    const result = {...config, mode:"rule", ipv6:false, proxies, "proxy-providers":providers,
        "proxy-groups":groups, "rule-providers":ruleProviders, rules,
        dns:{enable:true, ipv6:false, "enhanced-mode":"fake-ip", "fake-ip-range":"198.18.0.1/16",
            // 普通域名通过前置代理解析，代理服务器自身的域名单独解析以避免循环依赖。
            nameserver:dnsServers.map(url => url + "#前置节点"), "proxy-server-nameserver":dnsServers}};
    delete result["sub-rules"];
    return result;
}
