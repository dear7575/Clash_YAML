const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 使用虚构节点执行真实入口，不读取用户订阅或连接远程节点。
const files = ['Clash覆写JS脚本-ISP.js', 'Clash覆写JS脚本-ISP-APP.js'];
/**
 * 创建不连接真实服务的测试节点。
 * @param {string} name 测试节点名称
 * @returns {Object} 使用本地丢弃端口的 VLESS 节点
 */
const node = name => ({name, type:'vless', server:'127.0.0.1', port:9,
    uuid:'00000000-0000-4000-8000-000000000001'});

/**
 * 在独立上下文中运行覆写，返回生成配置；脚本异常直接传给测试框架。
 * @param {string} file 脚本文件名
 * @param {Object} config 虚构的输入配置
 * @param {Object} args Sub-Store 参数
 * @param {boolean} chain 是否注入虚构的链式 ISP
 * @returns {Object} 可跨上下文比较的生成配置
 */
function run(file, config, args = {}, chain = false) {
    const context = vm.createContext({$arguments:args, input:structuredClone(config)});
    let source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    if (chain) source = source.replace('const ISP_CHAIN = false;', 'const ISP_CHAIN = true;');
    vm.runInContext(source, context);
    if (chain) vm.runInContext('Object.assign(ispProxy, {server:"127.0.0.1", port:1080});', context);
    return JSON.parse(JSON.stringify(vm.runInContext('main(input)', context)));
}

for (const file of files) {
    test(`${file}：自带 VPS 落地自动建组，并保留在地区和自动出口中`, () => {
        const name = '🇺🇸 美国VPS-落地';
        const config = run(file, {proxies:[node(name), node('香港标准')]});
        for (const groupName of ['前置代理', '美国节点', '延迟自动', '故障转移', '负载均衡(散列)', '负载均衡(轮询)']) {
            assert.ok(config['proxy-groups'].find(g => g.name === groupName)?.proxies.includes(name), groupName);
        }
        for (const groupName of ['选择节点', 'ChatGPT', 'Claude', 'AI服务', '谷歌服务']) {
            const choices = config['proxy-groups'].find(g => g.name === groupName).proxies;
            assert.ok(choices.includes(name), groupName);
            assert.ok(!choices.includes('落地节点'), groupName);
        }
        const ai = config['proxy-groups'].find(g => g.name === 'AI服务');
        assert.equal(ai.proxies[0], 'REJECT');
        assert.equal(config['proxy-groups'].some(g => g.name === 'Wise'), file.includes('APP'));
    });

    test(`${file}：无 ISP 时 AI 默认拒绝，手动选择排除直连、特殊出站和自动分组`, () => {
        const special = ['direct', 'pass', 'compatible', 'reject', 'dns'].map(type => ({name:'美国 VPS-' + type, type}));
        const config = run(file, {proxies:[node('香港普通'), node('美国 VPS'), ...special]});
        const groups = new Map(config['proxy-groups'].map(g => [g.name, g]));
        assert.deepEqual(groups.get('手动选择').proxies, ['香港普通', '美国 VPS']);
        for (const name of ['ChatGPT', 'Claude', 'AI服务']) {
            assert.deepEqual(groups.get(name).proxies, ['REJECT', '美国 VPS', '手动选择']);
        }
        const google = groups.get('谷歌服务').proxies;
        assert.equal(google[0], '美国 VPS');
        assert.ok(google.includes('香港节点'));
        assert.ok(!google.some(n => ['选择节点', '直连', 'DIRECT'].includes(n)));
        if (file.includes('APP')) {
            assert.deepEqual(groups.get('Wise').proxies, ['美国 VPS', 'REJECT', '手动选择', 'DIRECT']);
        }
    });

    test(`${file}：无固定出口或只有直连时不得默认放行`, () => {
        const config = run(file, {proxies:[{name:'本机', type:'direct'}]});
        for (const group of config['proxy-groups']) {
            if (['手动选择', 'ChatGPT', 'Claude', 'AI服务', '谷歌服务', 'Wise'].includes(group.name)) {
                assert.equal(group.proxies[0], 'REJECT', group.name);
            }
        }
    });

    test(`${file}：敏感业务及拒绝兜底优先于旧订阅直连规则`, () => {
        const old = 'DOMAIN-SUFFIX,google.com,DIRECT';
        const {rules} = run(file, {proxies:[node('美国 VPS')], rules:[old]});
        const google = rules.indexOf('RULE-SET,google-mrs,谷歌服务');
        assert.ok(google > 0 && google < rules.indexOf(old));
        assert.equal(rules[google + 1], 'RULE-SET,google-mrs,REJECT');
        for (const [domain, group] of [['chatgpt.com','ChatGPT'], ['claude.ai','Claude'],
            ['gemini.google.com','AI服务'], ['aistudio.google.com','AI服务']]) {
            const condition = 'DOMAIN-SUFFIX,' + domain;
            const index = rules.indexOf('AND,((NETWORK,TCP),(' + condition + ')),' + group);
            assert.ok(index >= 0 && index < google, domain);
            assert.equal(rules[index + 1], condition + ',REJECT');
        }
    });

    test(`${file}：识别 VPS 和 DediOne，显式 false 仍关闭自动落地组`, () => {
        for (const name of ['美国 VPS', 'DediOne', '[DediOne] 美国']) {
            assert.ok(run(file, {proxies:[node(name)]})['proxy-groups'].find(g => g.name === '媒体服务').proxies.includes(name), name);
            assert.ok(!run(file, {proxies:[node(name)]}, {landing:false})['proxy-groups'].some(g => g.name === '前置代理'));
        }
        assert.ok(!run(file, {proxies:[node('香港标准')]})['proxy-groups'].some(g => g.name === '落地节点'));
    });

    test(`${file}：订阅中的 ISP 只进指定业务组，已有前置的 VPS 不再作为前置`, () => {
        const config = run(file, {proxies:[node('美国 ISP'), node('DediOne'),
            {...node('美国 VPS-2'), 'dialer-proxy':'DediOne'}]});
        for (const group of config['proxy-groups']) {
            const allowed = ['ChatGPT', 'Claude', 'AI服务', '谷歌服务'].includes(group.name);
            assert.equal(group.proxies.includes('美国 ISP'), allowed, group.name);
            if (group.name === '前置代理') assert.deepEqual(group.proxies, ['DediOne']);
            if (allowed) assert.ok(group.proxies.includes('美国 VPS-2'));
        }
    });

    test(`${file}：代理集合筛选与本地节点保持一致，FRP 仍被排除`, () => {
        const config = run(file, {proxies:[node('美国 VPS-落地'), node('美国 FRP')],
            'proxy-providers':{订阅:{type:'inline', payload:[node('美国 VPS-落地')]}}}, {landing:true});
        for (const name of ['美国节点', '延迟自动', '故障转移']) {
            const group = config['proxy-groups'].find(g => g.name === name);
            const exclusion = new RegExp(group['exclude-filter'].replace(/^\(\?i\)/, ''), 'i');
            assert.equal(exclusion.test('美国 VPS-落地'), false);
            assert.equal(exclusion.test('美国 FRP'), true);
        }
    });

    test(`${file}：内联集合也可自动识别落地，前置组包含安全的集合副本`, () => {
        const config = run(file, {'proxy-providers':{
            订阅:{type:'inline', payload:[node('美国 VPS'), node('香港入口')]}
        }});
        const groups = new Map(config['proxy-groups'].map(g => [g.name, g]));
        assert.ok(!groups.has('落地节点'));
        assert.deepEqual(groups.get('ChatGPT').use, ['订阅']);
        assert.equal(groups.get('前置代理').use.length, 1);
        assert.notEqual(groups.get('前置代理').use[0], '订阅');
        assert.ok(config['proxy-providers'][groups.get('前置代理').use[0]]);
        assert.deepEqual(groups.get('延迟自动').use, ['订阅']);
        const filter = new RegExp(groups.get('前置代理')['exclude-filter'].replace(/^\(\?i\)/, ''), 'i');
        assert.equal(filter.test('美国 VPS'), false);
        assert.equal(filter.test('美国 VPS-落地'), false);
        assert.equal(filter.test('美国 ISP'), true);
        assert.equal(filter.test('香港入口'), false);
    });

    test(`${file}：远程集合按业务独立筛选，只有 AI 和谷歌可选 ISP`, () => {
        const config = run(file, {'proxy-providers':{订阅:{type:'file', path:'./example.yaml'}}});
        const groups = new Map(config['proxy-groups'].map(g => [g.name, g]));
        const matches = (pattern, name) => new RegExp(pattern.replace(/^\(\?i\)/, ''), 'i').test(name);
        for (const name of ['ChatGPT', 'Claude', 'AI服务', '谷歌服务']) {
            const group = groups.get(name);
            const excluded = group['exclude-type'].split('|');
            assert.equal(group.proxies[0], 'REJECT');
            assert.ok(!excluded.includes('reject') && excluded.includes('direct'));
            assert.ok(!matches(group['exclude-filter'], 'REJECT'));
        }
        assert.ok(groups.get('手动选择')['exclude-type'].split('|').includes('direct'));
        assert.equal(groups.get('手动选择')['empty-fallback'], 'REJECT');
        for (const name of ['ChatGPT', 'Claude', 'AI服务', '谷歌服务', '选择节点', '媒体服务', '开发服务']) {
            const group = groups.get(name);
            assert.deepEqual(group.use, ['订阅']);
            assert.ok(matches(group.filter, '美国 VPS-落地'));
            assert.equal(matches(group.filter, '美国 ISP'), ['ChatGPT', 'Claude', 'AI服务', '谷歌服务'].includes(name));
        }
        for (const name of ['前置代理', '手动选择', 'GLOBAL', '延迟自动', '美国节点', '媒体服务']) {
            assert.ok(matches(groups.get(name)['exclude-filter'], '美国 ISP'), name);
        }
    });

    test(`${file}：自动识别本地落地后，前置组不会漏掉其他集合的入口`, () => {
        const config = run(file, {proxies:[node('美国 VPS')], 'proxy-providers':{
            订阅:{type:'inline', payload:[node('香港入口')]}
        }});
        assert.equal(config['proxy-groups'].find(g => g.name === '前置代理').use.length, 1);
    });

    test(`${file}：VPS 可用作链式 ISP 前置，生成的依赖无循环`, () => {
        const config = run(file, {proxies:[node('美国 VPS-落地'), node('香港入口')]}, {}, true);
        const groups = new Map(config['proxy-groups'].map(g => [g.name, g]));
        const proxies = new Map(config.proxies.map(p => [p.name, p]));
        assert.deepEqual(groups.get('前置代理').proxies, ['美国 VPS-落地', '香港入口']);
        const isp = config.proxies.find(p => p.type === 'socks5');
        assert.equal(isp['dialer-proxy'], '前置代理');
        assert.equal(groups.get('ChatGPT').proxies[0], isp.name);
        const allowed = ['ChatGPT', 'Claude', 'AI服务', '谷歌服务'];
        for (const group of groups.values()) {
            assert.notEqual(group.name, '落地节点');
            assert.equal(group.proxies.includes(isp.name), allowed.includes(group.name), group.name);
            if (!group.hidden && !['香港节点', '直连', '广告拦截'].includes(group.name)) {
                assert.ok(group.proxies.includes('美国 VPS-落地'), group.name);
            }
        }
        const done = new Set();
        const active = new Set();
        // 同时遍历分组成员和节点的前置引用，防止放宽筛选后形成代理链回环。
        const visit = name => {
            if (done.has(name)) return;
            assert.ok(!active.has(name), `代理链循环：${name}`);
            active.add(name);
            const group = groups.get(name);
            const proxy = proxies.get(name);
            for (const child of group?.proxies || []) visit(child);
            if (proxy?.['dialer-proxy']) visit(proxy['dialer-proxy']);
            active.delete(name);
            done.add(name);
        };
        for (const name of groups.keys()) visit(name);
    });
}
