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
        for (const groupName of ['落地节点', '美国节点', '延迟自动', '故障转移', '负载均衡(散列)', '负载均衡(轮询)']) {
            assert.ok(config['proxy-groups'].find(g => g.name === groupName)?.proxies.includes(name), groupName);
        }
        for (const groupName of ['选择节点', 'ChatGPT', 'Claude', 'AI服务', '谷歌服务']) {
            assert.ok(config['proxy-groups'].find(g => g.name === groupName).proxies.includes('落地节点'), groupName);
        }
        const ai = config['proxy-groups'].find(g => g.name === 'AI服务');
        assert.equal(ai.proxies[0] === 'REJECT', file.includes('APP'));
        assert.equal(config['proxy-groups'].some(g => g.name === 'Wise'), file.includes('APP'));
    });

    test(`${file}：识别 VPS 和 DediOne，显式 false 仍关闭自动落地组`, () => {
        for (const name of ['美国 VPS', 'DediOne', '[DediOne] 美国']) {
            assert.ok(run(file, {proxies:[node(name)]})['proxy-groups'].some(g => g.name === '落地节点'), name);
            assert.ok(!run(file, {proxies:[node(name)]}, {landing:false})['proxy-groups'].some(g => g.name === '落地节点'));
        }
        assert.ok(!run(file, {proxies:[node('香港标准')]})['proxy-groups'].some(g => g.name === '落地节点'));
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
        assert.ok(groups.has('落地节点'));
        assert.deepEqual(groups.get('落地节点').use, ['订阅']);
        assert.equal(groups.get('前置代理').use.length, 1);
        assert.notEqual(groups.get('前置代理').use[0], '订阅');
        assert.ok(config['proxy-providers'][groups.get('前置代理').use[0]]);
        assert.deepEqual(groups.get('延迟自动').use, ['订阅']);
        const filter = new RegExp(groups.get('前置代理')['exclude-filter'].replace(/^\(\?i\)/, ''), 'i');
        assert.equal(filter.test('美国 VPS'), true);
        assert.equal(filter.test('香港入口'), false);
    });

    test(`${file}：自动识别本地落地后，前置组不会漏掉其他集合的入口`, () => {
        const config = run(file, {proxies:[node('美国 VPS')], 'proxy-providers':{
            订阅:{type:'inline', payload:[node('香港入口')]}
        }});
        assert.equal(config['proxy-groups'].find(g => g.name === '前置代理').use.length, 1);
    });

    test(`${file}：链式 ISP 的前置排除落地节点，生成的依赖无循环`, () => {
        const config = run(file, {proxies:[node('美国 VPS-落地'), node('香港入口')]}, {}, true);
        const groups = new Map(config['proxy-groups'].map(g => [g.name, g]));
        const proxies = new Map(config.proxies.map(p => [p.name, p]));
        assert.deepEqual(groups.get('前置代理').proxies, ['香港入口']);
        const isp = config.proxies.find(p => p.type === 'socks5');
        assert.equal(isp['dialer-proxy'], '前置代理');
        assert.equal(groups.get('ChatGPT').proxies[0], isp.name);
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
