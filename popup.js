/* Console AI Debugger — popup：展示最近捕获概况 */
(async function () {
  const { cadRecent, cadUpdatedAt } = await chrome.storage.session.get(['cadRecent', 'cadUpdatedAt']);
  document.getElementById('count').textContent = cadRecent ? cadRecent.length + ' 条' : '0 条';
  document.getElementById('updated').textContent = cadUpdatedAt
    ? new Date(cadUpdatedAt).toLocaleTimeString()
    : '-';
})();
