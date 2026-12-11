/**
 * Clash 覆写 JS 脚本（简化版 - VPS 落地 + ISP 落地）
 *
 * 仿照 dear7575/Clash_YAML 里的 Clash覆盖JS脚本-ISP-APP.js 精简而来，
 * 只保留几个分组，不带地区分组、倍率分组等。
 *
 * ===== 用法 =====
 * 1. VPS 节点不用在这里填：它已经在你的 Sub-Store 订阅里（DediOne 本地订阅，
 *    server 是 XX.XX.XX.XX），脚本会自动按 server 找到它，改名成“美国VPS-落地”。
 * 2. ISP 节点只改下面 ispProxy 的 server / port / username / password。
 * 3. ISP_CHAIN = false：ISP 直连（默认）
 *    ISP_CHAIN = true ：ISP 走 VPS 前置，链路是 本机 -> VPS -> ISP，
 *    最终出口仍是 ISP。想单独用 ISP 就改回 false。
 * 4. 不要把填了账号密码的脚本上传到公开仓库。
 *
 * Sub-Store 传参（可选）：#landing=true&chain=true
 * 不支持传参的客户端直接改下面默认值。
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
    return String(v).toLowerCase() === "true" || v === "1";
}
const chainArg = parseBool(inArg.chain, ISP_CHAIN);

// ===================== 主函数 =====================

function main(config) {
    const proxies = config.proxies || [];

    // ---- 1. 找 VPS 节点，按 server 认，改名 ----
    let vpsName = null;
    for (const p of proxies) {
        if (p.server === VPS_SERVER) {
            p.name = VPS_NAME;
            vpsName = VPS_NAME;
            break;
        }
    }
    // 订阅里没按 server 找到，就按名字里带 VPS-落地 / 落地 的找
    if (!vpsName) {
        for (const p of proxies) {
            if (/VPS[-_ ]?落地|DediOne/i.test(p.name)) {
                vpsName = p.name;
                break;
            }
        }
    }

    // ---- 2. 注入 ISP 节点 ----
    const server = String(ispProxy.server || "").trim();
    const port = Number(ispProxy.port);
    const validISP = server
        && ispProxy.type === "socks5"
        && Number.isInteger(port) && port > 0 && port <= 65535
        && Boolean(ispProxy.username) === Boolean(ispProxy.password);

    const useChain = validISP && chainArg && vpsName;
    const ispName = validISP ? ispProxy.name : null;

    if (validISP) {
        const node = {
            ...ispProxy,
            server,
            port,
            name: ispName,
            ...(useChain ? { "dialer-proxy": vpsName } : {}),
        };
        // 链式时名字上标一下，方便一眼看出来
        if (useChain) node.name = ispName + " (链式)";
        proxies.push(node);
    }

    const ispFinalName = validISP
        ? (useChain ? ispName + " (链式)" : ispName)
        : null;

    // ---- 3. 落地节点列表 ----
    const landingNodes = [vpsName, ispFinalName].filter(Boolean);
    const allNames = proxies.map(p => p.name);

    config.proxies = proxies;

    // ---- 4. 分组（就这几个） ----
    const groups = [];

    // 落地节点：VPS + ISP 都在这里面
    if (landingNodes.length) {
        groups.push({
            name: "落地节点",
            type: "select",
            icon: K + "Location.png",
            proxies: landingNodes,
        });
    }

    // 选择节点：默认出口，落地节点优先
    groups.push({
        name: "选择节点",
        type: "select",
        icon: K + "Global.png",
        proxies: [
            ...(landingNodes.length ? ["落地节点"] : []),
            "延迟自动",
            ...allNames,
        ],
    });

    // 延迟自动：所有节点里自动选最快的
    groups.push({
        name: "延迟自动",
        type: "url-test",
        icon: K + "Auto.png",
        url: "http://www.gstatic.com/generate_204",
        interval: 300,
        tolerance: 50,
        proxies: allNames,
    });

    // AI 分组：一个组就够了，ISP 优先，其次落地节点，再手动选
    const aiChoices = [
        ...(ispFinalName ? [ispFinalName] : []),
        ...(landingNodes.length ? ["落地节点"] : []),
        "选择节点",
        "REJECT",
    ];
    groups.push({
        name: "AI服务",
        type: "select",
        icon: K + "OpenAI.png",
        proxies: [...new Set(aiChoices)],
    });

    // 谷歌服务：落地节点优先
    groups.push({
        name: "谷歌服务",
        type: "select",
        icon: K + "Google.png",
        proxies: [
            ...(landingNodes.length ? ["落地节点"] : []),
            "选择节点",
            "延迟自动",
        ],
    });

    config["proxy-groups"] = groups;

    // ---- 5. 规则（只留常用的） ----
    const rules = [
        "DOMAIN-SUFFIX,openai.com,AI服务",
        "DOMAIN-SUFFIX,chatgpt.com,AI服务",
        "DOMAIN-SUFFIX,oaistatic.com,AI服务",
        "DOMAIN-SUFFIX,oaiusercontent.com,AI服务",
        "DOMAIN-SUFFIX,anthropic.com,AI服务",
        "DOMAIN-SUFFIX,claude.ai,AI服务",
        "DOMAIN-SUFFIX,claude.com,AI服务",
        "DOMAIN-SUFFIX,google.com,谷歌服务",
        "DOMAIN-SUFFIX,googleapis.com,谷歌服务",
        "DOMAIN-SUFFIX,gstatic.com,谷歌服务",
        "DOMAIN-SUFFIX,youtube.com,谷歌服务",
        "DOMAIN-SUFFIX,gmail.com,谷歌服务",
        "DOMAIN-SUFFIX,github.com,选择节点",
        "GEOIP,CN,DIRECT",
        "MATCH,选择节点",
    ];
    config.rules = rules;

    // ---- 6. DNS / 其他 ----
    config.mode = "rule";
    config.ipv6 = false;
    config.dns = {
        enable: true,
        ipv6: false,
        "enhanced-mode": "fake-ip",
        "fake-ip-range": "198.18.0.1/16",
        nameserver: ["https://https://dns.google/dns-query", "https://cloudflare-dns.com/dns-query"],
        "proxy-server-nameserver": ["https://https://dns.google/dns-query", "https://cloudflare-dns.com/dns-query"],
    };

    return config;
}
