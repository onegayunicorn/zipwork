const APP_FILES = ['index.html', 'styles.css', 'main.js', 'upload.js', 'publish.js', 'manifest.webmanifest', 'sw.js', 'icon.svg', 'locales/en.json', 'miniapp.i18n.json'];
const API_ROOT = 'https://api.github.com';

export function initPublish({ $, t, setBusy, notify }) {
  const repoFields = () => {
    const value = $('#publishRepo').value.trim();
    let url;
    try { url = new URL(value); } catch (_) { throw new Error(t('publish.invalidRepo')); }
    const pieces = url.pathname.replace(/^\/+|\/+$/g, '').split('/');
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || pieces.length !== 2 || !/^[\w.-]+$/.test(pieces[0]) || !/^[\w.-]+(?:\.git)?$/i.test(pieces[1])) {
      throw new Error(t('publish.invalidRepo'));
    }
    const owner = pieces[0];
    const repo = pieces[1].replace(/\.git$/i, '');
    return { owner, repo, url: `https://github.com/${owner}/${repo}.git` };
  };

  const showToken = () => {
    const input = $('#publishToken');
    const visible = input.type === 'password';
    input.type = visible ? 'text' : 'password';
    $('#publishReveal').textContent = t(visible ? 'git.hide' : 'git.show');
    $('#publishReveal').setAttribute('aria-label', t(visible ? 'git.hide' : 'git.reveal'));
  };

  const githubRequest = async (path, token, options = {}) => {
    let response;
    try {
      response = await fetch(`${API_ROOT}${path}`, {
        ...options,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...options.headers,
        },
      });
    } catch (_) {
      throw new Error(t('publish.networkError'));
    }
    let data = {};
    try { data = await response.json(); } catch (_) { /* Some successful GitHub responses have no body. */ }
    if (!response.ok) {
      const detail = typeof data.message === 'string' ? ` ${data.message.slice(0, 180)}` : '';
      throw new Error(`${t('publish.githubError')} (${response.status}).${detail}`);
    }
    return data;
  };

  const readAppFiles = async () => Promise.all(APP_FILES.map(async (path) => {
    let response;
    try {
      response = await fetch(new URL(path, window.location.href), { cache: 'no-store' });
    } catch (_) {
      throw new Error(t('publish.sourceError'));
    }
    if (!response.ok) throw new Error(`${t('publish.sourceError')} (${path})`);
    return { path, content: await response.text() };
  }));

  const pushApp = async () => {
    const button = $('#publishPush');
    let repo;
    try { repo = repoFields(); } catch (error) { notify(error.message, 'error'); return; }
    const token = $('#publishToken').value.trim();
    const branch = $('#publishBranch').value.trim();
    if (!token) return notify(t('publish.tokenRequired'), 'error');
    if (!branch) return notify(t('publish.branchRequired'), 'error');
    button.disabled = true;
    setBusy(true, t('busy.publishingApp'));
    try {
      const files = await readAppFiles();
      const repoPath = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
      const publishPrefix = $('#pagesPath').value === '/docs' ? 'docs/' : '';
      const refPath = `${repoPath}/git/ref/heads/${encodeURIComponent(branch)}`;
      const ref = await githubRequest(refPath, token);
      const parentSha = ref.object?.sha;
      if (!parentSha) throw new Error(t('publish.branchError'));
      const parentCommit = await githubRequest(`${repoPath}/git/commits/${encodeURIComponent(parentSha)}`, token);
      const baseTree = parentCommit.tree?.sha;
      if (!baseTree) throw new Error(t('publish.branchError'));

      const blobs = await Promise.all(files.map(async (file) => {
        const blob = await githubRequest(`${repoPath}/git/blobs`, token, {
          method: 'POST',
          body: JSON.stringify({ content: file.content, encoding: 'utf-8' }),
        });
        return { path: `${publishPrefix}${file.path}`, mode: '100644', type: 'blob', sha: blob.sha };
      }));
      const tree = await githubRequest(`${repoPath}/git/trees`, token, {
        method: 'POST',
        body: JSON.stringify({ base_tree: baseTree, tree: blobs }),
      });
      const commit = await githubRequest(`${repoPath}/git/commits`, token, {
        method: 'POST',
        body: JSON.stringify({ message: 'Publish Zipwork app files', tree: tree.sha, parents: [parentSha] }),
      });
      await githubRequest(`${repoPath}/git/refs/heads/${encodeURIComponent(branch)}`, token, {
        method: 'PATCH',
        body: JSON.stringify({ sha: commit.sha, force: false }),
      });
      $('#publishToken').value = '';
      notify(t('publish.pushSuccess'), 'success');
    } catch (error) {
      notify(error.message || t('publish.pushError'), 'error');
    } finally {
      button.disabled = false;
      setBusy(false);
    }
  };

  const setupPages = async () => {
    const button = $('#pagesSetup');
    let repo;
    try { repo = repoFields(); } catch (error) { notify(error.message, 'error'); return; }
    const token = $('#publishToken').value.trim();
    const branch = $('#publishBranch').value.trim();
    if (!token) return notify(t('publish.tokenRequired'), 'error');
    if (!branch) return notify(t('publish.branchRequired'), 'error');
    button.disabled = true;
    setBusy(true, t('busy.settingPages'));
    try {
      const data = await githubRequest(`/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pages`, token, {
        method: 'PUT',
        body: JSON.stringify({ source: { branch, path: $('#pagesPath').value } }),
      });
      const site = data.html_url || (repo.repo.toLowerCase() === `${repo.owner}.github.io`.toLowerCase()
        ? `https://${repo.owner}.github.io/`
        : `https://${repo.owner}.github.io/${encodeURIComponent(repo.repo)}/`);
      $('#pagesLaunch').href = site;
      $('#pagesLaunch').hidden = false;
      $('#pagesStatus').textContent = t('publish.pagesConfigured');
      $('#publishToken').value = '';
      notify(t('publish.pagesSuccess'), 'success');
    } catch (error) {
      notify(error.message || t('publish.pagesError'), 'error');
    } finally {
      button.disabled = false;
      setBusy(false);
    }
  };

  $('#publishReveal').addEventListener('click', showToken);
  $('#publishPush').addEventListener('click', pushApp);
  $('#pagesSetup').addEventListener('click', setupPages);
}
