'use strict';
// 主管帳號：名單在 data/supervisors.json（只有姓名，沒有密碼）；PIN 由環境變數提供，不進版本控制。
//   SUPERVISOR_PINS=大遊艇:<PIN1>,黃以寗:<PIN2>,劉書翔:<PIN3>,賴伯恩:<PIN4>   每位主管各自的 PIN
//   SUPERVISOR_PIN=總管暗號                                          選用；總管 PIN 可用於任何主管身分（含管理員功能）
// 兩者都沒設＝本機展示模式，不驗證，主管以畫面上選的名字為準。
const crypto = require('node:crypto');
const accounts = require('../data/supervisors.json');

const same = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// 全形「，」「：」也接受（中文輸入法常會打出來）
const rawPins = () => String(process.env.SUPERVISOR_PINS || '').replace(/，/g, ',').replace(/：/g, ':');

function pinMap() {
  const out = new Map();
  for (const part of rawPins().split(',')) {
    const i = part.indexOf(':');
    if (i < 1) continue;
    const name = part.slice(0, i).trim(); const pin = part.slice(i + 1).trim();
    if (name && pin && accounts.some((a) => a.name === name)) out.set(name, pin);
  }
  return out;
}

const publicView = (a) => ({ id: a.id, name: a.name, group: a.group || null, admin: !!a.admin });
const list = () => accounts.map(publicView);
const byId = (id) => accounts.find((a) => a.id === id) || null;
const admin = () => accounts.find((a) => a.admin) || accounts[0];
// 只要有設任何 PIN 的環境變數就要求驗證——即使內容寫錯解析不出人，也寧可沒人能登入，不能默默變成完全不驗證
const authRequired = () => Boolean(process.env.SUPERVISOR_PIN || rawPins().trim());

// 回傳主管帳號；PIN 不符回 null。master PIN 可代表任何主管（沒指定就是管理員）。
function resolve(id, pin) {
  const chosen = byId(id);
  if (!authRequired()) return chosen || admin();
  const given = String(pin || '');
  const master = process.env.SUPERVISOR_PIN;
  if (master && same(given, master)) return chosen || admin();
  const own = chosen && pinMap().get(chosen.name);
  if (own && same(given, own)) return chosen;
  return null;
}

// 學員選的「組別」是主管的組別代號（A–D，不分大小寫），或舊版填的主管姓名（可加「班」「組」「的班」），自動分到那位主管的班
function ownerForGroup(group) {
  const base = String(group || '').replace(/\s+/g, '').replace(/(的)?(班|組)$/, '');
  if (!base) return null;
  const code = base.toUpperCase();
  return accounts.find((a) => (a.group && a.group === code) || a.name === base) || null;
}

// 啟動時印出誰有 PIN、哪些設定看不懂，免得上場才發現登不進去
function startupNotes() {
  const notes = [];
  const set = rawPins().split(',').map((x) => x.trim()).filter(Boolean);
  const valid = pinMap();
  for (const part of set) {
    const name = part.split(':')[0].trim();
    if (!valid.has(name)) notes.push(`[警告] SUPERVISOR_PINS 裡的「${part.replace(/:.*/, '')}」看不懂：格式要是 名字:PIN，名字必須是 ${accounts.map((a) => a.name).join('、')} 之一。`);
  }
  for (const [name, pin] of valid) if (/[^\x21-\x7e]/.test(pin)) notes.push(`[警告] ${name} 的 PIN 含中文或空白：網頁無法傳送這種 PIN，請改用英文字母、數字和半形符號。`);
  if (/[^\x21-\x7e]/.test(process.env.SUPERVISOR_PIN || '')) notes.push('[警告] SUPERVISOR_PIN（總管 PIN）含中文或空白：網頁無法傳送，請改用英文字母、數字和半形符號。');
  if (authRequired()) {
    const without = accounts.filter((a) => !valid.has(a.name)).map((a) => a.name);
    if (without.length && !process.env.SUPERVISOR_PIN) notes.push(`[提示] 這些主管沒有設定 PIN，無法登入：${without.join('、')}`);
    notes.push(`主管登入：需要 PIN（已設定 ${valid.size} 位${process.env.SUPERVISOR_PIN ? '，另有總管 PIN' : ''}）`);
  } else notes.push('主管登入：本機展示模式（沒設定 PIN，不驗證；公開網址前請設定 SUPERVISOR_PINS）');
  return notes;
}

module.exports = { startupNotes, list, byId, admin, authRequired, resolve, ownerForGroup, pinNames: () => [...pinMap().keys()] };
