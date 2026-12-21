import { Test } from 'supertest';

// supertest lauscht pro Request auf Port 0 (Dual-Stack "::") und verbindet sich mit
// 127.0.0.1. Haelt ein anderer Dienst auf dem Rechner (z. B. HomeKit) denselben Port
// nur per IPv4, landet der Request dort -> zufaellige 404 ohne Cookie.
// Ueber IPv6-Loopback erreicht der Request garantiert den eigenen Server.
const serverAddress = Test.prototype.serverAddress;
Test.prototype.serverAddress = function (...args) {
  return serverAddress.apply(this, args).replace('//127.0.0.1:', '//[::1]:');
};
