// GitHub backup/push: build a file plan from the workspace and commit it through
// the Git Data API (blobs -> tree -> commit -> ref update). Nothing here pushes
// automatically; the caller must obtain explicit user confirmation first.

import { CONFIG } from './config.js';
import { notebookToJson } from './ipynb.js';
import { findNode, getNodePath } from './storage.js';

export const GITHUB_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const GITHUB_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const SKIP_NAMES = new Set(['node_modules', '__pycache__', '.git', '.venv', 'venv', '.DS_Store']);

export class GitHubError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

const textEncoder = new TextEncoder();

export function utf8Length(text) {
  return textEncoder.encode(String(text)).length;
}

export function encodeBase64Utf8(text) {
  const bytes = textEncoder.encode(String(text == null ? '' : text));
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function decodeBase64Utf8(base64) {
  const cleaned = String(base64 == null ? '' : base64).replace(/\s+/g, '');
  if (!cleaned) return '';
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

// Accepts "owner/repo", GitHub URLs, git URLs and "/tree/<branch>" suffixes.
export function parseRepoSpec(input) {
  let raw = String(input == null ? '' : input).trim();
  if (!raw) throw new GitHubError('Enter a repository as owner/repo.');
  let branch = null;
  const urlMatch = raw.match(/^(?:https?:\/\/|git@)?(?:www\.)?github\.com[/:]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?(?:\/tree\/([^/\s#?]+))?\/?$/i);
  if (urlMatch) {
    raw = `${urlMatch[1]}/${urlMatch[2]}`;
    if (urlMatch[3]) branch = decodeURIComponent(urlMatch[3]);
  }
  const simple = raw.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  if (!simple) throw new GitHubError('Repository must look like owner/repo (for example octocat/hello-world).');
  const owner = simple[1];
  const repo = simple[2];
  if (owner.startsWith('.') || repo.startsWith('.') || owner === '..' || repo === '..') {
    throw new GitHubError('Repository owner and name cannot be dot paths.');
  }
  return { owner, repo, branch };
}

export function normalizeRepoPrefix(raw) {
  const parts = String(raw == null ? '' : raw).replace(/\\/g, '/').split('/');
  const out = [];
  for (const part of parts) {
    const seg = part.trim();
    if (!seg || seg === '.') continue;
    if (seg === '..') throw new GitHubError('The repository path cannot contain "..".');
    out.push(seg);
  }
  return out.join('/');
}

function encodeRefPath(branch) {
  return String(branch).split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

function joinPath(...parts) {
  return parts.filter((p) => p !== '' && p != null).join('/');
}

function isSkippedName(name) {
  return name.startsWith('.') || SKIP_NAMES.has(name);
}

// Build the list of files a push would write.
// opts: { root, scope: 'workspace'|'file'|'folder'|'node', targetId, prefix, pythonVersion }
export function buildPushPlan({ root, scope = 'workspace', targetId = null, prefix = '', pythonVersion = CONFIG.pythonVersion } = {}) {
  if (!root) throw new GitHubError('No workspace is loaded.');
  const basePrefix = normalizeRepoPrefix(prefix);
  const files = [];
  const skipped = [];
  let totalBytes = 0;
  const seen = new Set();

  const addFile = (node, repoPath, sourcePath) => {
    if (isSkippedName(node.name)) {
      skipped.push({ path: repoPath, reason: 'hidden/system file' });
      return;
    }
    const isNotebook = node.type === 'notebook';
    const content = isNotebook ? notebookToJson(node, { pythonVersion }) : String(node.content == null ? '' : node.content);
    const bytes = utf8Length(content);
    if (bytes > GITHUB_MAX_FILE_BYTES) {
      skipped.push({ path: repoPath, reason: `larger than ${Math.round(GITHUB_MAX_FILE_BYTES / (1024 * 1024))} MB` });
      return;
    }
    if (totalBytes + bytes > GITHUB_MAX_TOTAL_BYTES) {
      skipped.push({ path: repoPath, reason: `total would exceed ${Math.round(GITHUB_MAX_TOTAL_BYTES / (1024 * 1024))} MB` });
      return;
    }
    if (seen.has(repoPath)) {
      skipped.push({ path: repoPath, reason: 'duplicate path' });
      return;
    }
    seen.add(repoPath);
    totalBytes += bytes;
    files.push({ path: repoPath, sourcePath, content, bytes, type: isNotebook ? 'notebook' : 'file' });
  };

  const walk = (node, repoDir, sourceDir) => {
    if (!node) return;
    if (node.type === 'folder') {
      if (node.name && isSkippedName(node.name)) {
        skipped.push({ path: joinPath(repoDir, node.name), reason: 'hidden/system folder' });
        return;
      }
      const nextRepo = node.name ? joinPath(repoDir, node.name) : repoDir;
      const nextSource = node.name ? joinPath(sourceDir, node.name) : sourceDir;
      for (const child of node.children || []) walk(child, nextRepo, nextSource);
      return;
    }
    if (node.type === 'notebook') {
      const fileName = /\.ipynb$/i.test(node.name) ? node.name : `${node.name}.ipynb`;
      addFile(node, joinPath(repoDir, fileName), joinPath(sourceDir, fileName));
      return;
    }
    if (node.type === 'file') {
      addFile(node, joinPath(repoDir, node.name), joinPath(sourceDir, node.name));
    }
  };

  let label = 'the full workspace';
  let resolvedScope = scope;
  if (scope === 'workspace' || scope === 'node' && !targetId) {
    resolvedScope = 'workspace';
    walk(root, basePrefix, '');
  } else {
    const found = targetId ? findNode(root, targetId) : null;
    if (!found) throw new GitHubError('Choose what to push — the selected item no longer exists.');
    const node = found.node;
    const sourcePath = getNodePath(root, node.id) || node.name;
    if (scope === 'file' && node.type === 'folder') throw new GitHubError('Pick a file or notebook, or switch the scope to Folder.');
    if (scope === 'folder' && node.type !== 'folder') throw new GitHubError('Pick a folder, or switch the scope to File.');
    if (scope === 'file') {
      label = `file "${sourcePath}"`;
      walk(node, basePrefix, '');
    } else if (scope === 'folder') {
      label = `folder "${sourcePath}"`;
      walk(node, basePrefix, node.name);
    } else {
      label = `"${sourcePath}"`;
      walk(node, basePrefix, node.name);
    }
  }

  if (!files.length) {
    const hint = skipped.length ? ` (${skipped.length} skipped: ${skipped[0].path} — ${skipped[0].reason})` : '';
    throw new GitHubError(`Nothing to push from ${label}${hint}.`);
  }

  return {
    files,
    skipped,
    totalBytes,
    label,
    scope: resolvedScope,
    prefix: basePrefix,
  };
}

export class GitHubClient {
  constructor({ token, owner, repo, apiBase } = {}) {
    this.token = String(token || '').trim();
    this.owner = owner;
    this.repo = repo;
    this.apiBase = String(apiBase || (typeof window !== 'undefined' && window.PYFORGE_CONFIG && window.PYFORGE_CONFIG.githubApiBase) || CONFIG.github.apiBase).replace(/\/+$/, '');
    this.repoInfo = null;
  }

  repoUrl(suffix = '') {
    return `${this.apiBase}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${suffix}`;
  }

  async request(method, url, body, { allowStatus = [] } = {}) {
    if (!this.token) throw new GitHubError('Connect with a GitHub token first.', 401);
    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${this.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(url, init);
    } catch (err) {
      throw new GitHubError('Could not reach GitHub. Check your internet connection and try again.', 0);
    }
    let data = null;
    const text = await response.text();
    if (text) {
      try { data = JSON.parse(text); } catch (err) { data = null; }
    }
    if (!response.ok && !allowStatus.includes(response.status)) {
      const detail = data && data.message ? String(data.message) : '';
      if (response.status === 401) {
        throw new GitHubError('GitHub rejected the token (401). Check that it is valid and not expired.', 401);
      }
      if (response.status === 403) {
        const rate = response.headers.get('x-ratelimit-remaining') === '0';
        throw new GitHubError(rate
          ? 'GitHub API rate limit reached (403). Wait a little and try again.'
          : `GitHub refused the request (403)${detail ? `: ${detail}` : '. Check that the token has write access to this repository.'}`, 403);
      }
      if (response.status === 404) {
        throw new GitHubError('Repository or branch not found (404). Check the owner/repo, that the token can see it, and the branch name.', 404);
      }
      if (response.status === 409) {
        throw new GitHubError('GitHub reports the repository is empty or the ref does not exist (409). Retry the push.', 409);
      }
      if (response.status === 422) {
        if (/fast forward|reference does not exist|not a fast forward/i.test(detail)) {
          throw new GitHubError('The branch moved while pushing — reconnect and push again.', 422);
        }
        throw new GitHubError(`GitHub could not accept the commit (422)${detail ? `: ${detail}` : '.'}`, 422);
      }
      throw new GitHubError(`GitHub request failed (${response.status})${detail ? `: ${detail}` : ''}.`, response.status);
    }
    return data;
  }

  async connect() {
    const info = await this.request('GET', this.repoUrl(''));
    if (!info || typeof info !== 'object') throw new GitHubError('GitHub returned an unexpected repository response.');
    if (info.permissions && info.permissions.push === false) {
      throw new GitHubError('This token can read the repository but not push to it. Use a token with Contents: read and write.', 403);
    }
    this.repoInfo = info;
    return {
      owner: info.owner ? info.owner.login : this.owner,
      repo: info.name || this.repo,
      defaultBranch: info.default_branch || 'main',
      private: !!info.private,
      htmlUrl: info.html_url || `https://github.com/${this.owner}/${this.repo}`,
      empty: info.size === 0,
    };
  }

  async getRefOrNull(branch) {
    try {
      const data = await this.request('GET', this.repoUrl(`/git/ref/heads/${encodeRefPath(branch)}`), undefined, { allowStatus: [404, 409] });
      return data && data.object ? data.object.sha : null;
    } catch (err) {
      if (err instanceof GitHubError && (err.status === 404 || err.status === 409)) return null;
      throw err;
    }
  }

  async getCommit(sha) {
    return this.request('GET', this.repoUrl(`/git/commits/${encodeURIComponent(sha)}`));
  }

  async getDefaultBranch() {
    if (this.repoInfo && this.repoInfo.default_branch) return this.repoInfo.default_branch;
    const info = await this.connect();
    return info.defaultBranch;
  }

  async listCommits(branch = null, perPage = 12) {
    const ref = branch || await this.getDefaultBranch();
    const limit = Math.max(1, Math.min(50, Number(perPage) || 12));
    const data = await this.request('GET', this.repoUrl(`/commits?sha=${encodeURIComponent(ref)}&per_page=${limit}`));
    return Array.isArray(data) ? data.map((item) => ({
      sha: item.sha,
      message: item.commit && item.commit.message ? String(item.commit.message).split('\n')[0] : '',
      date: item.commit && item.commit.author ? item.commit.author.date : '',
      author: item.commit && item.commit.author ? item.commit.author.name : '',
    })) : [];
  }

  async getTree(treeSha, recursive = true) {
    return this.request('GET', this.repoUrl(`/git/trees/${encodeURIComponent(treeSha)}${recursive ? '?recursive=1' : ''}`));
  }

  async getBlob(blobSha) {
    const data = await this.request('GET', this.repoUrl(`/git/blobs/${encodeURIComponent(blobSha)}`));
    if (!data) return '';
    if (data.encoding === 'base64' || !data.encoding) return decodeBase64Utf8(data.content || '');
    return String(data.content || '');
  }

  // Read the text files at a branch tip (optionally under a repo prefix) so
  // the pull panel can diff them against the workspace before anything changes.
  async fetchRepoFiles({ branch = null, prefix = '' } = {}) {
    const targetBranch = String(branch || '').trim() || await this.getDefaultBranch();
    const commitSha = await this.getRefOrNull(targetBranch);
    if (!commitSha) {
      return { branch: targetBranch, commitSha: null, treeSha: null, files: {}, skipped: [] };
    }
    const commit = await this.getCommit(commitSha);
    const treeSha = commit && commit.tree ? commit.tree.sha : null;
    if (!treeSha) return { branch: targetBranch, commitSha, treeSha: null, files: {}, skipped: [] };
    const tree = await this.getTree(treeSha, true);
    const entries = (tree && tree.tree) || [];
    const basePrefix = normalizeRepoPrefix(prefix);
    const skipped = [];
    const selected = [];
    for (const entry of entries) {
      if (!entry || entry.type !== 'blob' || !entry.path) continue;
      if (basePrefix && !(entry.path === basePrefix || entry.path.startsWith(`${basePrefix}/`))) continue;
      const rel = basePrefix ? entry.path.slice(basePrefix.length).replace(/^\/+/, '') : entry.path;
      if (!rel) continue;
      if (rel.split('/').some((seg) => isSkippedName(seg))) {
        skipped.push({ path: rel, reason: 'hidden/system file' });
        continue;
      }
      if (Number(entry.size) > GITHUB_MAX_FILE_BYTES) {
        skipped.push({ path: rel, reason: 'file too large' });
        continue;
      }
      selected.push({ entry, rel });
    }
    const files = {};
    let totalBytes = 0;
    for (const { entry, rel } of selected.slice(0, 300)) {
      if (totalBytes > GITHUB_MAX_TOTAL_BYTES) {
        skipped.push({ path: rel, reason: 'total size cap reached' });
        continue;
      }
      if (rel.toLowerCase().endsWith('.ipynb')) {
        skipped.push({ path: rel, reason: 'notebook file skipped' });
        continue;
      }
      const content = await this.getBlob(entry.sha);
      if (utf8Length(content) > GITHUB_MAX_FILE_BYTES) {
        skipped.push({ path: rel, reason: 'file too large' });
        continue;
      }
      files[rel] = content;
      totalBytes += utf8Length(content);
    }
    return { branch: targetBranch, commitSha, treeSha, files, skipped };
  }

  async createBlob(content) {
    const data = await this.request('POST', this.repoUrl('/git/blobs'), {
      content: encodeBase64Utf8(content),
      encoding: 'base64',
    });
    if (!data || !data.sha) throw new GitHubError('GitHub did not return a blob SHA.');
    return data.sha;
  }

  // Push files as one commit on `branch`. Creates the branch from the default
  // branch when missing.
  async pushFiles({ branch = 'main', message = 'Update from PyForge', files = [] } = {}) {
    if (!Array.isArray(files) || !files.length) throw new GitHubError('No files to push.');
    if (this.token && message.includes(this.token)) message = 'Update from PyForge';
    const targetBranch = String(branch || '').trim();
    if (!targetBranch) throw new GitHubError('Enter a branch name.');
    const defaultBranch = await this.getDefaultBranch();

    // Resolve the starting commit for the target branch, creating it from the
    // default branch when it does not exist yet.
    let parentSha = await this.getRefOrNull(targetBranch);
    let createdBranch = false;
    if (!parentSha) {
      const baseSha = targetBranch === defaultBranch ? null : await this.getRefOrNull(defaultBranch);
      if (baseSha) {
        await this.request('POST', this.repoUrl('/git/refs'), { ref: `refs/heads/${targetBranch}`, sha: baseSha });
        parentSha = baseSha;
        createdBranch = true;
      } else if (targetBranch !== defaultBranch) {
        // Either both are missing (empty repo) or the default is missing too.
        parentSha = null;
      }
    }

    let baseTreeSha = null;
    if (parentSha) {
      const parentCommit = await this.getCommit(parentSha);
      baseTreeSha = parentCommit && parentCommit.tree ? parentCommit.tree.sha : null;
    }

    // Upload blobs with bounded concurrency.
    const blobShas = new Array(files.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < files.length) {
        const index = cursor;
        cursor += 1;
        blobShas[index] = await this.createBlob(files[index].content);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, files.length) }, () => worker()));

    const treeBody = {
      tree: files.map((file, index) => ({
        path: String(file.path).replace(/^\/+/, ''),
        mode: '100644',
        type: 'blob',
        sha: blobShas[index],
      })),
    };
    if (baseTreeSha) treeBody.base_tree = baseTreeSha;
    const treeData = await this.request('POST', this.repoUrl('/git/trees'), treeBody);
    if (!treeData || !treeData.sha) throw new GitHubError('GitHub did not return a tree SHA.');

    const commitBody = {
      message: String(message || 'Update from PyForge').slice(0, 4000),
      tree: treeData.sha,
      parents: parentSha ? [parentSha] : [],
    };
    const commitData = await this.request('POST', this.repoUrl('/git/commits'), commitBody);
    if (!commitData || !commitData.sha) throw new GitHubError('GitHub did not return a commit SHA.');

    if (parentSha) {
      await this.request('PATCH', this.repoUrl(`/git/refs/heads/${encodeRefPath(targetBranch)}`), {
        sha: commitData.sha,
        force: false,
      });
    } else {
      await this.request('POST', this.repoUrl('/git/refs'), {
        ref: `refs/heads/${targetBranch}`,
        sha: commitData.sha,
      });
      createdBranch = targetBranch !== defaultBranch || true;
    }

    return {
      branch: targetBranch,
      commitSha: commitData.sha,
      commitUrl: `${this.repoInfo && this.repoInfo.html_url ? this.repoInfo.html_url : `https://github.com/${this.owner}/${this.repo}`}/commit/${commitData.sha}`,
      files: files.length,
      createdBranch,
    };
  }
}
