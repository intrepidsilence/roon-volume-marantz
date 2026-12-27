"use strict";

// node-roon-api calls ip.subnet(address, netmask).broadcastAddress to find the Roon Core on each
// IPv4 network, and nothing else. package.json ("overrides") gives it this file instead of 'ip'.

function toNumber(address) {
    const parts = String(address).split('.');
    if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) {
        throw new Error(`Invalid IPv4 address: ${address}`);
    }
    return parts.reduce((n, p) => n * 256 + Number(p), 0);
}

exports.subnet = (address, netmask) => {
    const last = (toNumber(address) | ~toNumber(netmask)) >>> 0;
    return { broadcastAddress: [24, 16, 8, 0].map((shift) => (last >>> shift) & 255).join('.') };
};
