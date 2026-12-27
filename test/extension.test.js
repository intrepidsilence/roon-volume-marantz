"use strict";

// The real extension (app.js, Roon's own library, the XML parser and the web socket) between a
// stand-in Roon Core and a stand-in receiver, all on this computer. Run: npm test
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { WebSocketServer } = require('ws');
const MarantzClient = require('../marantz-client');

const root = path.join(__dirname, '..');
const receiver = { db: '-40.0', mute: 'off', commands: [], reply: null };
const core = { requests: new Map(), nextId: 1, controls: {} };
let receiverServer, coreServer, app, folder, output = '';

async function until(what, check) {
    for (let i = 0; i < 100; i++) {
        const value = check();
        if (value) return value;
        await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`${what} did not happen within 10 seconds\n${output}`);
}

const statusXml = () => `<?xml version="1.0" encoding="utf-8" ?>
<item><Power><value>ON</value></Power><MasterVolume><value>${receiver.db}</value></MasterVolume><Mute><value>${receiver.mute}</value></Mute></item>`;

function startReceiver() {
    receiverServer = http.createServer((request, response) => {
        const [address, command] = request.url.split('?');
        if (address === '/goform/formMainZone_MainZoneXmlStatusLite.xml') return response.end(receiver.reply ?? statusXml());
        if (address !== '/goform/formiPhoneAppDirect.xml') return response.writeHead(404).end();
        receiver.commands.push(command);
        if (command === 'MUON' || command === 'MUOFF') receiver.mute = command === 'MUON' ? 'on' : 'off';
        const volume = /^MV(\d+)$/.exec(command);
        if (volume) receiver.db = (Number(volume[1]) / (volume[1].length === 3 ? 10 : 1) - 80).toFixed(1);
        response.end();
    });
    return new Promise((done) => receiverServer.listen(0, '127.0.0.1', done));
}

// Roon's messages: "MOO/1 <verb> <name>", headers, an empty line, JSON.
function send(first, id, body) {
    const json = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = json ? `Content-Length: ${json.length}\nContent-Type: application/json\n` : '';
    core.socket.send(Buffer.concat([Buffer.from(`MOO/1 ${first}\nRequest-Id: ${id}\n${headers}\n`), json ?? Buffer.alloc(0)]));
}
function ask(name, body, onReply = () => {}) {
    const id = String(core.nextId++);
    core.requests.set(id, onReply);
    send(`REQUEST ${name}`, id, body);
}
function onMessage(data) {
    const text = data.toString();
    const [head, json] = [text.slice(0, text.indexOf('\n\n')), text.slice(text.indexOf('\n\n') + 2)];
    const [, verb, name] = /^MOO\/1 (\w+) (.*)/.exec(head);
    const id = /Request-Id: (.*)/.exec(head)[1];
    const body = json ? JSON.parse(json) : undefined;
    if (verb !== 'REQUEST') return core.requests.get(id)?.(name, body);
    if (name.endsWith('/info')) return send('COMPLETE Success', id, { core_id: 'stand-in', display_name: 'Stand-in', display_version: '1' });
    if (name.endsWith('/register')) {
        core.extension = body;
        send('CONTINUE Registered', id, { core_id: 'stand-in', display_name: 'Stand-in', display_version: '1', token: 'none', provided_services: [] });
        ask('com.roonlabs.volumecontrol:1/subscribe_controls', { subscription_key: 1 }, (kind, reply) => {
            for (const c of [...(reply.controls ?? []), ...(reply.controls_added ?? []), ...(reply.controls_changed ?? [])]) core.controls[c.control_key] = c;
        });
    }
}

before(async () => {
    await startReceiver();
    coreServer = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    coreServer.on('connection', (socket) => { core.socket = socket; socket.on('message', onMessage); });
    await new Promise((done) => coreServer.once('listening', done));
    folder = fs.mkdtempSync(path.join(process.env.TEST_FOLDER ?? os.tmpdir(), 'roon-volume-'));
    for (const f of ['app.js', 'settings.js', 'volume-control.js', 'marantz-client.js']) fs.copyFileSync(path.join(root, f), path.join(folder, f));
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(folder, 'node_modules'));
    fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify({
        ...JSON.parse(fs.readFileSync(path.join(root, 'config.json.example'))),
        settings: { receiver_count: '1', ip_address_1: '127.0.0.1', port_1: String(receiverServer.address().port), device_name_1: 'Test' },
    }));
    app = spawn(process.execPath, ['--require', path.join(__dirname, 'no-network.js'), 'app.js'],
        { cwd: folder, env: { ...process.env, CORE_PORT: String(coreServer.address().port) } });
    for (const stream of [app.stdout, app.stderr]) stream.on('data', (d) => { output += d; });
});
after(() => {
    app?.kill('SIGKILL');
    for (const socket of coreServer?.clients ?? []) socket.terminate();
    coreServer?.close();
    receiverServer?.closeAllConnections();
    receiverServer?.close();
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
});

const control = () => core.controls.receiver_1;

test('searches every network, signs in to Roon and offers the receiver', async () => {
    await until('sign-in', () => control());
    assert.equal(core.extension.extension_id, 'com.example.roon.marantz-denon-http');
    assert.ok(core.extension.provided_services.includes('com.roonlabs.volumecontrol:1'));
    assert.equal(control().display_name, 'Test');
    for (const list of Object.values(os.networkInterfaces())) {
        for (const { family, address, netmask } of list) {
            if (family !== 'IPv4') continue;
            const mask = netmask.split('.');
            const broadcast = address.split('.').map((n, i) => n | (~mask[i] & 255)).join('.');
            assert.ok(output.includes(`SEARCH ${broadcast}:9003`), `no search on ${broadcast}`);
        }
    }
});

test('shows the receiver\'s own volume and mute', async () => {
    await until('volume 40', () => control().volume_value === 40);
    Object.assign(receiver, { db: '-29.5', mute: 'on' });
    await until('volume 50.5, muted', () => control().volume_value === 50.5 && control().is_muted === true);
    Object.assign(receiver, { db: '0', mute: 'off' });
    await until('volume 80 (0 dB)', () => control().volume_value === 80 && control().is_muted === false);
});

test('Roon sets the volume: absolute, half steps, relative and one step', async () => {
    const set = (mode, value) => ask('com.roonlabs.volumecontrol:1/set_volume', { control_key: 'receiver_1', mode, value });
    set('absolute', 30);
    await until('MV30', () => receiver.commands.includes('MV30'));
    await until('volume 30', () => control().volume_value === 30);
    set('absolute', 45.5);
    await until('MV455', () => receiver.commands.includes('MV455'));
    await until('volume 45.5', () => control().volume_value === 45.5);
    set('relative', -5);
    await until('MV405', () => receiver.commands.includes('MV405'));
    set('relative_step', 1);
    await until('MVUP', () => receiver.commands.includes('MVUP'));
});

test('odd and hostile answers from the receiver do not stop it', async () => {
    const bomb = `<!DOCTYPE x [<!ENTITY a "${'a'.repeat(1000)}">${[...'bcdefgh'].map((n, i) => `<!ENTITY ${n} "${`&${'abcdefg'[i]};`.repeat(20)}">`).join('')}]><item><MasterVolume><value>&h;</value></MasterVolume></item>`;
    const seen = [];
    const client = new MarantzClient('127.0.0.1', String(receiverServer.address().port));
    client.on('error', (e) => seen.push(e));
    for (const reply of ['', 'not xml', '<item>', '<item/>', '<item><MasterVolume/></item>', '<item><MasterVolume><value>x</value></MasterVolume></item>',
        '<item><__proto__><polluted>1</polluted></__proto__></item>', '<a>'.repeat(5000), bomb]) {
        receiver.reply = reply;
        const started = Date.now();
        await client.getStatus();
        assert.ok(Date.now() - started < 2000, `slow answer to ${reply.slice(0, 40)}`);
        assert.equal(client.currentVolume, null, `a volume from ${reply.slice(0, 40)}`);
        assert.equal({}.polluted, undefined);
    }
    receiver.reply = null;
    receiver.db = '--';
    assert.equal((await client.getStatus()).volume, 0, 'lowest volume');
    receiver.db = '-20.0';
    await until('volume 60', () => control().volume_value === 60);
    assert.equal(app.exitCode, null);
});

test('stops cleanly', async () => {
    app.kill('SIGTERM');
    await until('exit', () => app.exitCode === 0);
});
