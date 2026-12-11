// The links from History and Replay to the game and to History (class
// back-link). When the linked page is an earlier one in this tab's history,
// the link goes back to it. The browser, or the app, has usually kept that
// page as it was, so a run in progress in the game goes on. Opening the game
// page again would end that run.
//
// Without the Navigation API the links open their pages as any link does.
'use strict';

(() => {
  // index.html and / are the same page.
  const pageOf = url => url.pathname.replace(/\/(index\.html)?$/, '/');
  // The game's sequence is in its address, except for pi (updateSequenceHash
  // in script.js).
  const sequenceOf = url => decodeURIComponent(url.hash.slice(1)) || 'pi';

  // How many steps back the nearest page like `link` is, or 0 when there is
  // none. With `sameSequence`, only a page on the link's sequence counts.
  function stepsBack(link, sameSequence) {
    if (!window.navigation || !navigation.currentEntry) return 0;
    const now = navigation.currentEntry.index;
    const entries = navigation.entries();
    for (let i = now - 1; i >= 0; i--) {
      const url = entries[i].url && new URL(entries[i].url);
      if (!url || pageOf(url) !== pageOf(link)) continue;
      return !sameSequence || sequenceOf(url) === sequenceOf(link) ? now - i : 0;
    }
    return 0;
  }

  // On the document, so it runs after History's own listener on its link
  // (stats.js), which puts the sequence into the link, and sets
  // data-same-sequence when the user chose that sequence on History.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a.back-link');
    if (!a || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const steps = stepsBack(new URL(a.href), a.hasAttribute('data-same-sequence'));
    if (!steps) return;
    e.preventDefault();
    history.go(-steps);
  });
})();
