"use strict";

// Loaded before app.js in the tests. Keeps Roon's search for a Core off the network, so a test can
// never reach a real Roon Core: nothing is sent, and the only answer comes from the stand-in.
const dgram = require('dgram');
const EventEmitter = require('events');

const props = { service_id: '00720724-5143-4a9b-abac-0e50cba674bb', unique_id: 'stand-in', http_port: process.env.CORE_PORT };
const parts = [Buffer.from('SOOD\x02X')];
for (const [name, value] of Object.entries(props)) {
    parts.push(Buffer.from([name.length]), Buffer.from(name), Buffer.from([0, value.length]), Buffer.from(value));
}
const answer = Buffer.concat(parts);

dgram.createSocket = () => {
    const socket = new EventEmitter();
    socket.bind = (options, ready) => setImmediate(ready);
    socket.setBroadcast = socket.setMulticastTTL = socket.addMembership = () => {};
    socket.close = () => setImmediate(() => socket.emit('close'));
    socket.send = (buffer, offset, length, port, address) => {
        console.log(`SEARCH ${address}:${port}`);
        setImmediate(() => socket.emit('message', answer, { address: '127.0.0.1', port }));
    };
    return socket;
};
