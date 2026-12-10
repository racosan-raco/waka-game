/*
 * 保存層。収録状態 / 進行状況 / 正答履歴 / その他 を、別々のキーで管理する。
 * localStorage が使えない環境ではメモリ上で動作する（その場合、閉じると消える）。
 */
const Store = (() => {
  const P = 'wakaGame.v1.';
  const KEYS = ['collection', 'progress', 'history', 'meta'];
  const mem = {};
  function read(key, fallback) {
    try {
      const s = localStorage.getItem(P + key);
      if (s !== null) return JSON.parse(s);
    } catch (e) { /* 保存不可・破損時は既定値 */ }
    return key in mem ? mem[key] : fallback;
  }
  function write(key, val) {
    mem[key] = val;
    try { localStorage.setItem(P + key, JSON.stringify(val)); } catch (e) { /* 保存不可 */ }
  }
  function clearAll() {
    KEYS.forEach(k => {
      delete mem[k];
      try { localStorage.removeItem(P + k); } catch (e) { /* noop */ }
    });
  }
  return { read, write, clearAll };
})();
