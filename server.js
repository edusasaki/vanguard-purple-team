'use strict';
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');
const Scene = require('./engine/SceneEngine');
const Parser = require('./engine/CommandParser');
const Events = require('./engine/EventBus');
const MatchManager = require('./engine/MatchManager');

Scene.init();
const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 16384 });
const matches = new MatchManager();
app.use(express.static(path.join(__dirname, 'public')));

function playerSocket(room, role) {
  return io.sockets.sockets.get(room.players.find(p => p.role === role)?.socketId);
}
function sync(socket, room, player, initial = false) {
  socket.emit('lobby-state', matches.public(room));
  const s = Scene.getState(room.id);
  if (!s || !player.role) return;
  if (initial) {
    socket.emit('game-started', { company: s.company, targetIp: '192.168.1.100' });
    if (player.role === 'blue') {
      socket.emit('company-info', { company: s.company, employees: s.employees.map(e => ({
        name: e.name, role: e.role, department: e.department, email: e.email
      })) });
      socket.emit('inbox-sync', s.inbox);
    }
  }
  socket.emit('state-update', player.role === 'blue' ? Scene.getBlueState(room.id) : Scene.getPublicState(room.id));
  if (player.role === 'blue') socket.emit('blue-app-data', Scene.getBlueAppData(room.id));
}
function publish(room, initial = false) {
  for (const player of room.players) {
    const socket = io.sockets.sockets.get(player.socketId);
    if (socket) sync(socket, room, player, initial);
  }
}
function bind(room) {
  Events.on(room.id, '*', event => {
    if (event.scoreRed) room.players.find(p => p.role === 'red').score += event.scoreRed;
    if (event.scoreBlue) room.players.find(p => p.role === 'blue').score += event.scoreBlue;
    const s = Scene.getState(room.id);
    if (s && (!s.logsDisabled || event.actor !== 'red'))
      playerSocket(room, 'blue')?.emit('log-entry', { time: event.timestamp, level: event.logLevel, event: event.logMsg });
    matches.save(room);
  });
}
for (const room of matches.rooms.values()) bind(room);

function emitter(room) {
  return (event, data) => {
    if (event === 'state-update') return publish(room);
    if (event === 'red-async') playerSocket(room, 'red')?.emit('command-result', { command: '', ...data });
    else {
      playerSocket(room, 'blue')?.emit(event, data);
      playerSocket(room, 'red')?.emit(event, data);
    }
  };
}
function context(socket) {
  const room = matches.rooms.get(socket.data.roomId);
  const player = room?.players.find(p => p.socketId === socket.id && p.token === socket.data.token);
  if (!room || !player) throw new Error('Entre na sala pelo lobby.');
  if (matches.tick(room)) publish(room);
  return { room, player, state: Scene.getState(room.id) };
}
function blue(socket, phases = ['preparation', 'attack']) {
  const ctx = context(socket);
  if (ctx.player.role !== 'blue' || !phases.includes(ctx.room.phase)) throw new Error('Ação indisponível para seu papel ou fase.');
  return ctx;
}
function reportContext(socket) {
  const ctx = context(socket);
  if (ctx.room.phase !== 'finished') throw new Error('O relatório estará disponível no fim da partida.');
  return ctx;
}
function defense(room, message, payload = {}, options = {}) {
  return Events.emit(room.id, 'DEFENSE_APPLIED', payload, { actor: 'blue', logMsg: message, ...options });
}
function patch(room, s, id) {
  const vuln = s.vulns.find(v => v.id === id);
  if (!vuln) throw new Error('Vulnerabilidade não encontrada neste cenário.');
  if (vuln.patched) throw new Error('Essa vulnerabilidade já foi corrigida.');
  const event = defense(room, vuln.logMessages?.patched || 'Correção aplicada: ' + vuln.name,
    { vulnerabilityId: vuln.id, name: vuln.name, correction: vuln.defensePatterns?.[0] });
  vuln.patched = true;
  vuln.defenseId = event.id;
  if (vuln.service === 'ssh') { s.sshPatched = true; s.patchExpiry = Number.MAX_SAFE_INTEGER; }
}
function attach(socket, room, payload) {
  const former = matches.rooms.get(socket.data.roomId);
  if (former && former.id !== room.id) {
    const old = former.players.find(p => p.socketId === socket.id);
    if (old) { old.socketId = null; old.ready = false; }
    socket.leave(former.id);
    matches.save(former);
    publish(former);
  }
  const previous = room.players.find(p => p.token === payload.token)?.socketId;
  const player = matches.join(room, payload.token, payload.name, socket.id);
  socket.data.roomId = room.id;
  socket.data.token = payload.token;
  socket.join(room.id);
  if (previous && previous !== socket.id) io.sockets.sockets.get(previous)?.disconnect(true);
  socket.emit('player-session', { playerId: player.id, roomId: room.id });
  sync(socket, room, player, true);
  publish(room);
}
io.on('connection', socket => {
  const on = (name, handler) => socket.on(name, payload => {
    try { handler(payload ?? {}); }
    catch (error) {
      socket.emit('action-error', error.message);
      socket.emit('blue-action-denied', { reason: error.message });
    }
  });
  on('create-room', data => {
    if (typeof data.token !== 'string' || !/^[a-f0-9-]{36}$/i.test(data.token)) throw new Error('Sessão inválida.');
    const room = matches.create();
    bind(room);
    attach(socket, room, data);
    socket.emit('room-created', { roomId: room.id });
  });
  on('join-room', data => {
    const room = matches.rooms.get(data.roomId);
    if (!room) throw new Error('Sala não encontrada.');
    attach(socket, room, data);
  });
  on('choose-role', data => {
    const { room, player } = context(socket);
    matches.choose(room, player, data.choice);
    publish(room);
  });
  on('configure-match', data => {
    const { room, player } = context(socket);
    matches.configure(room, player, data);
    publish(room);
  });
  on('player-ready', data => {
    const { room, player } = context(socket);
    if (room.phase !== 'lobby' || typeof data.ready !== 'boolean') throw new Error('Confirmação inválida.');
    player.ready = data.ready;
    matches.save(room);
    publish(room);
  });
  on('start-match', () => {
    const { room, player } = context(socket);
    matches.start(room, player);
    publish(room, true);
  });
  on('next-round', () => {
    const { room, player } = context(socket);
    matches.next(room, player);
    publish(room, true);
  });
  on('red-command', command => {
    const { room, player } = context(socket);
    if (player.role !== 'red') throw new Error('Somente o Vermelho pode usar o terminal.');
    const result = Parser.parse(room.id, command, emitter(room));
    socket.emit('command-result', { command: typeof command === 'string' && !/^(submit|capture)-flag/i.test(command.trim()) ? command : '', ...result });
    if (result.captured) matches.finish(room, 'O Vermelho capturou a bandeira.', true);
    publish(room);
  });
  on('blue-configure-flag', data => {
    const { room, state: s } = blue(socket, ['preparation']);
    if (data.encrypted && !room.config.encryption) throw new Error('A criptografia está desativada nesta partida.');
    if (typeof data.secret === 'string' && data.secret !== data.secret.trim()) throw new Error('O segredo não pode começar ou terminar com espaços.');
    if (data.path === '/root/.flag-key') throw new Error('Esse caminho é reservado à chave.');
    const hash = crypto.createHash('sha256').update(typeof data.secret === 'string' && data.secret || s.flag.content).digest('hex');
    if (room.usedFlagHashes?.includes(hash)) throw new Error('Use um segredo diferente nesta rodada.');
    Scene.flagMgr.configure(s.filesystem, s.flag, data);
    syncKey(s);
    defense(room, 'Arquivo da bandeira configurado.', {}, { hidden: true });
    socket.emit('flag-saved');
    publish(room);
  });
  on('blue-generate-flag', () => {
    const { room, state: s } = blue(socket, ['preparation']);
    s.flag.content = 'FLAG{' + crypto.randomBytes(12).toString('hex') + '}';
    Scene.flagMgr.write(s.filesystem, s.flag);
    socket.emit('flag-generated', { secret: s.flag.content });
    publish(room);
  });
  on('blue-toggle', data => {
    const { room, state: s } = blue(socket);
    const service = data.service === 'webserver' ? 'http' : data.service;
    if (typeof service !== 'string' || service !== 'firewall' && !Object.hasOwn(s.services, service)) throw new Error('Serviço inválido.');
    if (service === 'firewall') {
      s.firewall = !s.firewall;
      s.bypassGranted = false;
      const event = defense(room, 'Firewall ' + (s.firewall ? 'ativado.' : 'desativado.'));
      s.firewallDefenseId = event.id;
    } else {
      s.services[service].active = !s.services[service].active;
      const event = defense(room, service.toUpperCase() + (s.services[service].active ? ' ativado.' : ' desativado.'), { service });
      s.serviceDefenses[service] = event.id;
    }
    publish(room);
  });
  on('blue-fix-vulnerability', data => {
    const { room, state } = blue(socket);
    patch(room, state, data.id);
    publish(room);
  });
  on('blue-patch-ssh', () => {
    const { room, state: s } = blue(socket);
    const pending = s.vulns.filter(v => v.service === 'ssh' && !v.patched);
    if (!pending.length) throw new Error('O SSH já está protegido.');
    pending.forEach(v => patch(room, s, v.id));
    publish(room);
  });
  on('blue-honeypot', () => {
    const { room, state: s } = blue(socket);
    s.honeypot = !s.honeypot;
    s.honeypotDefenseId = defense(room, 'Armadilha ' + (s.honeypot ? 'ativada.' : 'desativada.')).id;
    publish(room);
  });
  on('blue-kill-session', () => {
    const { room, state: s } = blue(socket, ['attack']);
    if (s.accessLevel === 'none') throw new Error('Nenhuma sessão invasora ativa.');
    if (Date.now() < s.killSessionCooldown) throw new Error('Aguarde o intervalo de contenção.');
    Scene.setAccessLevel(room.id, 'none');
    s.decrypted = false;
    s.flagRead = false;
    s.killSessionCooldown = Date.now() + 15000;
    Parser.result(s, 'error', 'Sua sessão foi encerrada pelo Azul', 'Você precisa obter acesso novamente.');
    defense(room, 'Sessão invasora encerrada.', {}, { scoreBlue: 2, rewardKey: 'containment' });
    if (s.backdoor) s.timers.backdoor = setTimeout(() => {
      if (Scene.getState(room.id) !== s || s.phase !== 'attack' || !s.backdoor || s.accessLevel !== 'none') return;
      Scene.setAccessLevel(room.id, 'user');
      Events.emit(room.id, 'BACKDOOR_RECOVERED', {}, { actor: 'red', logLevel: 'CRIT', logMsg: 'Persistência recuperou o acesso básico.' });
      emitter(room)('red-async', Parser.result(s, 'success', 'Sua persistência recuperou o acesso básico', 'O Azul encerrou a sessão, mas ainda não removeu a persistência.'));
      publish(room);
    }, 15000);
    socket.emit('blue-kill-session-success');
    publish(room);
  });
  on('blue-remove-backdoor', () => {
    const { room, state: s } = blue(socket, ['attack']);
    if (!s.backdoor) throw new Error('Nenhuma persistência encontrada.');
    s.backdoor = false;
    clearTimeout(s.timers.backdoor);
    defense(room, 'Persistência removida.', {}, { scoreBlue: 1, rewardKey: 'persistence' });
    publish(room);
  });
  on('blue-reset', () => {
    const { room, state: s } = blue(socket, ['attack']);
    if (!s.compromised && !s.backdoor && !s.logsDisabled) throw new Error('O sistema não precisa de restauração.');
    Scene.resetGame(room.id);
    Parser.result(s, 'info', 'O Azul restaurou o ambiente', 'Seu acesso foi removido. As correções e a bandeira foram preservadas.');
    defense(room, 'Ambiente restaurado; bandeira, correções e histórico preservados.', {}, { scoreBlue: 2, rewardKey: 'recovery' });
    publish(room);
  });
  on('blue-block-bypass', () => {
    const { room, state: s } = blue(socket, ['attack']);
    if (!s.bypassActive && !s.bypassGranted) throw new Error('Nenhuma rota alternativa ativa.');
    clearTimeout(s.timers.bypass);
    clearTimeout(s.timers.bypassExpiry);
    s.bypassActive = false;
    s.bypassGranted = false;
    defense(room, 'Rota alternativa interrompida.', {}, { scoreBlue: 1, rewardKey: 'bypass' });
    Parser.result(s, 'error', 'O Azul interrompeu a rota alternativa', 'Verifique os serviços para planejar outra tentativa.');
    emitter(room)('bypass-blocked', { msg: 'O Azul interrompeu a rota alternativa.' });
    publish(room);
  });
  on('blue-block-phishing', () => {
    const { room, state: s } = blue(socket, ['attack']);
    if (!s.phishingActive) throw new Error('Nenhuma campanha ativa.');
    clearTimeout(s.timers.phishing);
    s.phishingActive = false;
    if (s.vulns.some(v => v.id === 'phishing_user' && !v.patched)) patch(room, s, 'phishing_user');
    defense(room, 'Campanha de phishing interrompida.', {}, { scoreBlue: 1, rewardKey: 'phishing' });
    Parser.result(s, 'error', 'A campanha foi bloqueada pelo Azul', 'Tente outro serviço disponível.');
    emitter(room)('phishing-blocked', { msg: 'A campanha foi bloqueada pelo Azul.' });
    publish(room);
  });
  on('blue-secure-artifact', data => {
    const { room, state: s } = blue(socket);
    if (room.phase === 'attack' && (!room.config.movement || s.flag.moves >= 2 || Date.now() - s.flag.lastMovedAt < 60000))
      throw new Error('Movimento indisponível. Durante o ataque: no máximo dois, com intervalo de 60 segundos.');
    if (!Scene.moveFlag(room.id, data.destinationId)) throw new Error('Destino inválido ou ocupado.');
    if (room.phase === 'attack') { s.flag.moves++; s.flag.lastMovedAt = Date.now(); }
    defense(room, 'Bandeira movida para outro arquivo.', {}, { hidden: true });
    publish(room);
  });
  on('blue-encrypt-flag', () => {
    const { room, state: s } = blue(socket, ['preparation']);
    if (!room.config.encryption) throw new Error('Criptografia desativada no lobby.');
    const key = Scene.encryptFlag(room.id);
    if (!key) throw new Error('A bandeira já está criptografada.');
    syncKey(s);
    socket.emit('flag-encrypted-key', { key });
    defense(room, 'Bandeira criptografada.', {}, { hidden: true });
    publish(room);
  });
  on('blue-get-app-data', () => { const { room } = blue(socket, ['preparation', 'attack', 'round-end', 'finished']); publish(room); });
  on('blue-ls', data => {
    const { room } = blue(socket, ['preparation', 'attack', 'round-end', 'finished']);
    socket.emit('ls-result', { ...Scene.listDir(room.id, typeof data.path === 'string' ? data.path : '/'), requestId: data.requestId });
  });
  on('blue-read-file', data => {
    const { room } = blue(socket, ['preparation', 'attack', 'round-end', 'finished']);
    socket.emit('file-content', Scene.readFile(room.id, data.path));
  });
  on('get-report', () => { const { room, player } = reportContext(socket); socket.emit('report-data', matches.report(room, player)); });
  on('save-explanation', data => {
    const { room, player } = reportContext(socket);
    matches.annotate(room, player, data);
    socket.emit('explanation-saved');
    socket.emit('report-data', matches.report(room, player));
  });
  socket.on('disconnect', () => {
    const room = matches.rooms.get(socket.data.roomId);
    const player = room?.players.find(p => p.socketId === socket.id);
    if (player) {
      player.socketId = null;
      player.ready = false;
      matches.save(room);
      publish(room);
    }
  });
});
function syncKey(s) {
  Scene.flagMgr.remove(s.filesystem, '/root/.flag-key');
  if (s.flag.encrypted) {
    s.filesystem['/'].children.root.children['.flag-key'] = {
      type: 'file', hidden: true, content: s.flag.key, size: s.flag.key.length, modified: new Date().toISOString()
    };
  }
}
let ticker;
server.on('listening', () => {
  ticker = setInterval(() => {
    for (const room of matches.rooms.values()) {
      if (matches.tick(room)) publish(room);
      const s = Scene.getState(room.id);
      if (room.phase === 'attack' && s) {
        if (s.services.http.active) s.httpDownSince = null;
        else {
          s.httpDownSince ||= Date.now();
          if (Date.now() - s.httpDownSince >= 60000 && !s.availabilityPenalized) {
            s.availabilityPenalized = true;
            Events.emit(room.id, 'AVAILABILITY_PENALTY', {}, { actor: 'blue', logMsg: 'Indisponibilidade prolongada do servidor web.', scoreBlue: -1, rewardKey: 'availability' });
            publish(room);
          }
        }
      }
    }
  }, 250);
  ticker.unref();
});
server.on('close', () => clearInterval(ticker));
if (require.main === module) server.listen(process.env.PORT || 3000, () =>
  console.log('Vanguard disponível em http://localhost:' + server.address().port));
module.exports = { app, server, io, matches, publish };

