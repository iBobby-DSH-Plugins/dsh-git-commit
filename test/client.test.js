import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { DEFAULT_IGNORED_SUBREPOSITORY_DIRS } from '../lib/protocol.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

// These names are from the shipped DSH Web/Desktop profile and the actual
// published manifest identities (packages/client/{connection,ui-renderer,
// ui-layout,ui-session,ui-sidebar-right}/package.json), not invented services.
const BUILT_IN_CLIENT_PACKAGES = new Set([
  '@deepseek-ai/dsh-client-connection',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-session',
  '@deepseek-ai/dsh-client-ui-sidebar-right',
]);

test('DSH boot graph can materialize the Client under its exact npm package identity', () => {
  const registrations = new Map();
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: ({ id, factory }) => registrations.set(id, factory) } },
  });
  assert.equal(registrations.size, 1, 'one client registration per bundle');
  assert.equal(typeof registrations.get(manifest.name), 'function',
    `DSH expects __ModuleLoader__.load to register ${manifest.name}, not an unscoped alias`);
});

test('Client injects every service it reads from ctx', () => {
  // DSH 0.2.1-rc.3 hard-fails activation with "cannot get property <name>
  // without inject" when apply() touches a service missing from the plugin's
  // inject list. Reading ctx.locale without declaring it took the whole Web
  // boot down, so the list is derived from the bundle's actual reads.
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  const registrations = [];
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: (entry) => registrations.push(entry) } },
  });
  const plugin = registrations[0].factory(() => ({ createElement() {} }));
  const read = new Set([...source.matchAll(/\bctx\.([A-Za-z_$][\w$]*)/g)].map((match) => match[1]));
  read.delete('effect'); // Cordis context method, not an injected service.
  assert.deepEqual([...read].sort(), [...plugin.inject].sort(),
    'every ctx service must be declared in the plugin inject list');
});

test('Client loader declares only real DSH package dependencies', () => {
  assert.equal(manifest.name, '@ibobbyts/dsh-git-commit');
  assert.equal(manifest.dsh.client.platform, 'web');
  assert.equal(manifest.exports['./client'], './lib/client.js');
  assert.deepEqual(new Set(manifest.dsh.client.inject), BUILT_IN_CLIENT_PACKAGES);
  for (const dependency of manifest.dsh.client.inject) {
    assert.ok(BUILT_IN_CLIENT_PACKAGES.has(dependency), `unknown package ${dependency}`);
  }
  assert.ok(!manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-runtime'));
});

function readVirtualDom(node, predicate, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) readVirtualDom(child, predicate, found);
    return found;
  }
  if (!node || typeof node !== 'object') return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) readVirtualDom(child, predicate, found);
  return found;
}

/** Minimal hook scheduler runs the published browser bundle (including effects). */
function clientHarness({ initial = 'one', failSave = false, initialHide = false, initialShowTokens = false, initialColor = '#f59e0b', branchName = 'main', defaultBranch = 'main', actionResults = {}, initialPosition = null, simulateDom = false, initialGlobalModel = null, initialRepositoryModel = null, dshDefaultModel = null, fakeNow = null, initialLocale = 'en', subrepositories = {}, includeSubrepositories = {}, commitResult = null, statusResponse = null, legacyStatus = false, workspaceResponse = null, catalogModels = [{provider:'mock',model:'m',providerName:'Mock',name:'M'}, {provider:'mock',model:'alt',providerName:'Mock',name:'Alt'}] } = {}) {
  const sessions = { ids: ['one', 'two'], byId: {
    one: { id: 'one', cwd: '/example/repo-one' },
    two: { id: 'two', cwd: '/example/plain-directory' },
  }};
  const selected = { value: initial, subscribe: () => () => {}, getSnapshot() { return selected.value; } };
  const saved = { globalInstruction: 'Global', model: initialGlobalModel, autoHideNonGit: initialHide, showTokenDetails: initialShowTokens, countdownColor: initialColor, floatingPosition:initialPosition };
  const repoConfig = { repositoryInstruction: 'Repository', inheritGlobal: true, repositoryModel: initialRepositoryModel };
  const calls = [];
  const includes = { ...includeSubrepositories };
  const includesChildren = cwd => includes[cwd] !== false;
  const excludedPaths = new Map();
  const ignoredDirectories = new Map();
  const ignoredFor = cwd => ignoredDirectories.get(cwd) ?? DEFAULT_IGNORED_SUBREPOSITORY_DIRS;
  const childRoots = new Set(Object.values(subrepositories).flat().map(entry => entry.root));
  const isRepo = cwd => cwd?.includes('repo-one') || childRoots.has(cwd);
  const settingsFor = cwd => ({ ...saved, modelConcurrency: saved.modelConcurrency ?? {}, includeSubrepositories: includesChildren(cwd),
    excludedSubrepositoryPaths: [...(excludedPaths.get(cwd) ?? [])], ignoredSubrepositoryDirs: ignoredFor(cwd),
    ...(isRepo(cwd) ? { ...repoConfig, isRepository: true, root: cwd } : { repositoryInstruction:'',inheritGlobal:true,repositoryModel:null,isRepository:false,root:null }),
  });
  const locale = {
    snapshot: Object.freeze({active: initialLocale, revision: 0}),
    listeners: new Set(), dictionaries: new Map(),
    getSnapshot() { return this.snapshot; },
    getLocale() { return this.snapshot; },
    subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
    register(ns, dictionaries) {
      this.dictionaries.set(ns, dictionaries);
      return () => { if (this.dictionaries.get(ns) === dictionaries) this.dictionaries.delete(ns); };
    },
    bind(ns) { return (key, params) => {
      const dicts = this.dictionaries.get(ns);
      const dict = dicts?.[this.snapshot.active] ?? dicts?.en ?? {};
      const template = dict[key] ?? dicts?.en?.[key] ?? key;
      return params ? template.replace(/\{(\w+)\}/g, (match, name) =>
        name in params ? String(params[name]) : match) : template;
    }; },
    setLocale(active) {
      this.snapshot = Object.freeze({active, revision: this.snapshot.revision + 1});
      for (const listener of this.listeners) listener();
    },
  };
  let activeScope;
  const React = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) {
      const scope=activeScope, idx=scope.index++;
      if (!(idx in scope.hooks)) scope.hooks[idx] = { value: typeof initial === 'function' ? initial() : initial };
      return [scope.hooks[idx].value, value => {
        const next = typeof value === 'function' ? value(scope.hooks[idx].value) : value;
        if (!Object.is(scope.hooks[idx].value, next)) scope.stateChanges = (scope.stateChanges ?? 0) + 1;
        scope.hooks[idx].value = next;
      }];
    },
    useRef(initial) {
      const scope=activeScope, idx=scope.index++;
      if (!(idx in scope.hooks)) scope.hooks[idx]={current:initial};
      return scope.hooks[idx];
    },
    useSyncExternalStore(_subscribe,getSnapshot) { return getSnapshot(); },
    useEffect(callback,deps) {
      const scope=activeScope, idx=scope.index++, previous=scope.hooks[idx];
      if(previous && deps.length===previous.deps.length && deps.every((x,i)=>x===previous.deps[i]))return;
      scope.hooks[idx]={deps,cleanup:previous?.cleanup};
      scope.pending.push({idx,callback});
    },
  };
  React.useLayoutEffect = React.useEffect;
  const registrations = [], definitions = new Map(), slotEntries = new Map(), tabTypes = new Map(), opened=[], styleTags=[];
  const listeners = new Map();
  let observed=[];
  const storage = new Map();
  const container={clientWidth:800,clientHeight:600,getBoundingClientRect:()=>({left:0,top:0})};
  const window = {
    innerWidth:800, innerHeight:600,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    __ModuleLoader__: { load: entry => registrations.push(entry) },
    addEventListener(type,cb){if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(cb);},
    removeEventListener(type,cb){listeners.get(type)?.delete(cb);},
    ResizeObserver:class {constructor(fn){this.fn=fn;observed.push(this);}observe(){}disconnect(){observed=observed.filter(x=>x!==this);}},
  };
  const document = {
    createElement: () => ({ dataset: {}, remove() {} }),
    head: { appendChild: item => styleTags.push(item) },
  };
  let nextInterval=1, nextExpiry=1;
  const intervals=new Map(), expiries=new Map();
  let clockNow = fakeNow;
  const testTimeout=(fn,delay)=>{
    // Fake-clock tests capture all timers, including resumed sub-10s notice timeouts.
    if (clockNow !== null || (delay>=9000 && delay<=10000)) { const id=nextExpiry++; expiries.set(id,fn); return id; }
    return setTimeout(fn,delay);
  };
  const cancelTimeout=id=>{
    if (typeof id==='number' && expiries.delete(id)) return;
    clearTimeout(id);
  };
  runInNewContext(readFileSync(new URL('../lib/client.js',import.meta.url),'utf8'), {
    window,document,setTimeout:testTimeout,clearTimeout:cancelTimeout,
    Date:clockNow === null ? Date : class extends Date {static now(){return clockNow;}},
    setInterval:(fn, delay)=>{const id=nextInterval++; intervals.set(id,{fn,delay});return id;},
    clearInterval:(id)=>intervals.delete(id),
  });
  assert.equal(registrations.length,1);
  const plugin=registrations[0].factory(name=>{
    assert.equal(name,'react');return React;
  });
  plugin.apply({
    locale,
    effect: callback=>callback(),
    connection:{rpc:{call:async(_channel,_endpoint,{method,payload})=>{
      calls.push({method,payload});
      let value;
      if(method==='changeToken') value={token:isRepo(payload.cwd) ? 1 : null};
      else if(method==='status') {
        value=isRepo(payload.cwd)
          ? {isRepository:true,root:payload.cwd,branch:branchName,defaultBranch,canMergeAndDelete:!!defaultBranch&&branchName!==defaultBranch&&branchName!=='main',additions:268,deletions:141,stagedFiles:0,untracked:0,binary:0}
          : {isRepository:false,root:null};
        if (statusResponse) value = await statusResponse(payload, value);
        if (!legacyStatus && value.isRepository && !Object.hasOwn(value, 'hasChanges'))
          value = { ...value, hasChanges: !!(value.additions || value.deletions || value.stagedFiles || value.untracked || value.binary) };
      }
      else if(method==='settings') value=settingsFor(payload.cwd);
      else if(method==='workspaceRepositories') {
        value={directory:payload.cwd,root:isRepo(payload.cwd)?payload.cwd:null,
          includeSubrepositories:includesChildren(payload.cwd), ignoredSubrepositoryDirs: ignoredFor(payload.cwd),
          children:(subrepositories[payload.cwd] ?? []).filter(child => !child.relativePath.split('/').some(part => ignoredFor(payload.cwd).includes(part)) &&
            (payload.discover || (includesChildren(payload.cwd) && !excludedPaths.get(payload.cwd)?.has(child.relativePath))))};
        if (workspaceResponse) value = await workspaceResponse(payload, value);
      }
      else if(method==='models')value={models:catalogModels,defaultModel:dshDefaultModel};
      else if(method==='saveSettings'){
        if(failSave)throw new Error('Permission denied');
        for(const [key,val] of Object.entries(payload.patch)) {
          if(['repositoryInstruction','inheritGlobal','repositoryModel'].includes(key)) {
            if(payload.cwd?.includes('repo-one'))repoConfig[key]=val;
          } else if (key==='includeSubrepositories') includes[payload.cwd]=val;
          else if (key==='ignoredSubrepositoryDirs') ignoredDirectories.set(payload.cwd, val ?? DEFAULT_IGNORED_SUBREPOSITORY_DIRS);
          else if (key==='subrepositorySelection') {
            const excluded = excludedPaths.get(payload.cwd) ?? new Set();
            for (const [path, selected] of Object.entries(val)) {
              if (selected) excluded.delete(path);
              else excluded.add(path);
            }
            excludedPaths.set(payload.cwd, excluded);
          }
          else if (key==='modelConcurrency') saved.modelConcurrency={...saved.modelConcurrency,...val};
          else saved[key]=val;
        }
        value=settingsFor(payload.cwd);
      }else if(method==='commit')value=commitResult ? await commitResult(payload) : {
        success:true,scope:'all',hash:'e9f98bd',additions:268,deletions:141,
        message:'feat(ui): show a commit summary\n\nBody: intentionally hidden in the overlay',
        llm:{calls:3,inputTokens:12450,outputTokens:680,cacheReadTokens:8000,
          cacheWriteTokens:100,latencyMs:710,outputSpeedTps:91.2,durationMs:4100},
      };
      else if (method === 'push' || method === 'mergeAndDelete') {
        const response = actionResults[method];
        value = typeof response === 'function' ? await response() : response ?? { success: true, source: branchName, target: defaultBranch };
      }
      else throw new Error(`Unexpected RPC ${method}`);
      return {ok:true,value};
    } }},
    sidebarRight:{mounted:selected,openTab:kind=>opened.push(kind)},
    sidebarRightTabs:{register:def=>{tabTypes.set(def.kind,def);return()=>{};}},
    slots:{inject:(_key,callback)=>callback(),register:(opts,comp)=>{
      definitions.set(opts.name,comp);
      slotEntries.set(opts.name,opts);
      return()=>{};
    }},
  });
  function mount(slot) {
    const component=definitions.get(slot);
    assert.equal(typeof component,'function',slot);
    return {component,hooks:[],index:0,pending:[],children:new Map()};
  }
  function render(scope,props={useSessions:selector=>selector(sessions)}) {
    scope.index=0;scope.pending=[];activeScope=scope;
    const tree=scope.component(props);
    activeScope=undefined;
    const seen = new Set();
    const expand = (node, path) => {
      if (Array.isArray(node)) return node.map((child, i) => expand(child, path + '/' + (child?.props?.key ?? i)));
      if (!node || typeof node !== 'object') return node;
      if (typeof node.type !== 'function') return { ...node, children: expand(node.children, path) };
      seen.add(path);
      let child = scope.children.get(path);
      if (!child) {
        child = { component:node.type,hooks:[],index:0,pending:[],children:new Map() };
        scope.children.set(path, child);
      }
      return render(child, node.props);
    };
    const dom=expand(tree, '');
    for (const [key, child] of scope.children) if (!seen.has(key)) {
      unmount(child); scope.children.delete(key);
    }
    if(simulateDom) {
      const root=readVirtualDom(dom,n=>n.props?.className==='dgc-root')[0];
      if(root?.props?.ref) {
        const collapsed=readVirtualDom(dom,n=>n.props?.className?.includes('dgc-card-collapsed')).length>0;
        const nonGit=readVirtualDom(dom,n=>n.props?.className?.includes('dgc-card-no-repo')).length>0;
        const width=collapsed?44:nonGit?200:180;
        const height=collapsed?44:nonGit?46:120;
        root.props.ref.current={offsetParent:container,offsetWidth:width,offsetHeight:height,
          offsetTop:root.props.style.top??container.clientHeight-root.props.style.bottom-height};
      }
    }
    for(const {idx,callback} of scope.pending){
      scope.hooks[idx].cleanup?.();
      scope.hooks[idx].cleanup=callback();
    }
    return dom;
  }
  function unmount(scope){for(const child of scope.children.values())unmount(child);for(const slot of scope.hooks)if(typeof slot?.cleanup==='function')slot.cleanup();}
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const fireIntervals = delay => Array.from(intervals.values()).filter(timer => timer.delay === delay).forEach(timer => timer.fn());
  const fireExpiry=()=>{const current=[...expiries.values()];expiries.clear();current.forEach(fn=>fn());};
  const fireFirstExpiry=()=>{const first=expiries.entries().next().value;if(first){expiries.delete(first[0]);first[1]();}};
  const resize=(width,height,rootOffset={})=>{
    container.clientWidth=width;container.clientHeight=height;
    window.innerWidth=width;window.innerHeight=height;
    for(const scope of Array.from(observed)) scope.fn();
    for(const listener of listeners.get('resize')??[]) listener();
  };
  const advanceTime = ms => {if (clockNow === null) throw new Error('fakeNow required'); clockNow += ms;};
  return {sessions,selected,saved,repoConfig,calls,opened,definitions,slotEntries,tabTypes,styleTags,mount,render,unmount,settle,fireIntervals,fireExpiry,fireFirstExpiry,resize,container,advanceTime,locale,storage};
}

const matchButton = (name) => node=>node.type==='button' && node.props['aria-label']===name;
const textOf = node=> typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join(' ') : (node?.children??[]).map(textOf).join(' ');
const switchTab = (render,scope,name) => {
  const tab=readVirtualDom(render(scope),matchButton(name))[0];
  assert.equal(tab?.props?.role,'tab',`missing ${name} tab`);
  tab.props.onClick();
  return render(scope);
};
const namedSelect = (dom,name) => readVirtualDom(dom,node=>node.type==='select' && node.props['aria-label']===name)[0];


test('the floating panel and settings follow the DSH language live', async()=>{
  const t=clientHarness();
  const pill=t.mount('shell.overlay');
  t.render(pill);await t.settle();t.render(pill);
  const tab=t.mount('sidebar.right.pane.tab');
  t.render(tab);await t.settle();
  assert.equal(readVirtualDom(t.render(pill),matchButton('Commit settings')).length,1);
  assert.equal(readVirtualDom(t.render(tab),matchButton('Repository')).length,1);
  t.locale.setLocale('zh');
  assert.equal(t.tabTypes.get('gitCommitSettings').title(),'Git 提交设置');
  let floating=t.render(pill);
  assert.equal(readVirtualDom(floating,matchButton('提交设置')).length,1);
  assert.equal(readVirtualDom(floating,matchButton('暂存并提交所有更改')).length,1);
  assert.equal(readVirtualDom(floating,matchButton('折叠 Git 提交浮窗')).length,1);
  let page=t.render(tab);
  assert.equal(readVirtualDom(page,matchButton('仓库')).length,1);
  assert.match(textOf(page),/继承全局设置 \(Mock \/ M\)/);
  assert.match(textOf(page),/仓库提交指令/);
  page=switchTab(t.render,tab,'全局');
  assert.match(textOf(page),/全局提交指令/);
  assert.match(textOf(page),/在非 Git 项目中自动隐藏浮窗/);
  assert.equal(readVirtualDom(page,matchButton('恢复浮窗默认位置')).length,0);
  const detail=t.mount('plugins.bundle.config');
  assert.equal(readVirtualDom(t.render(detail,{view:'page'}),
    matchButton('恢复浮窗默认位置')).length,1);
  await readVirtualDom(floating,matchButton('暂存并提交所有更改'))[0].props.onClick();
  floating=t.render(pill);
  assert.match(textOf(floating),/已提交 e9f98bd/);
  assert.match(textOf(floating),/feat\(ui\): show a commit summary/);
  t.locale.setLocale('en');
  assert.equal(t.tabTypes.get('gitCommitSettings').title(),'Git commit settings');
  assert.equal(readVirtualDom(t.render(pill),matchButton('Commit settings')).length,1);
  assert.match(textOf(t.render(pill)),/Committed e9f98bd/);
  assert.equal(readVirtualDom(t.render(tab),matchButton('Global')).length,1);
  assert.equal(readVirtualDom(t.render(detail,{view:'page'}),
    matchButton('Reset floating window position')).length,1);
  t.unmount(detail);t.unmount(tab);t.unmount(pill);
});

test('Simplified Chinese is DSH zh and unprovided languages fall back to English', async()=>{
  const t=clientHarness({initial:'two',initialLocale:'zh'});
  const pill=t.mount('shell.overlay');
  t.render(pill);await t.settle();
  assert.match(textOf(t.render(pill)),/当前目录不是 Git 仓库/);
  const tab=t.mount('sidebar.right.pane.tab');
  t.render(tab);await t.settle();t.render(tab);
  assert.match(textOf(t.render(tab)),/全局提交指令/);
  t.locale.setLocale('ja');
  assert.match(textOf(t.render(pill)),/Not a git repository/);
  assert.match(textOf(t.render(tab)),/Global commit instruction/);
  t.unmount(tab);t.unmount(pill);
});

test('initial empty Session does not crash the global overlay; navigating to a repository activates it',async()=>{
  // In DSH the root shell mounts before a Session is selected. Previously,
  // optional-chain undefined === cwd undefined was true and null.data threw,
  // permanently retiring the shell.overlay entry for every later Session.
  const t=clientHarness({initial:null});
  const pill=t.mount('shell.overlay');
  assert.doesNotThrow(()=>t.render(pill));
  assert.equal(t.render(pill),null,'without selected Session no panel should show');
  t.selected.value='one';
  const loading=t.render(pill);
  assert.notEqual(loading,null,'selecting a Session reactivates the same mount');
  await t.settle();
  const ready=t.render(pill);
  const branch=readVirtualDom(ready,node=>node.props?.className==='dgc-branch');
  assert.equal(branch.length,1);
  assert.equal(branch[0].props.title,'main');
  assert.equal(textOf(branch[0]),'main');
  // Switching away later must again avoid a null-data dereference.
  t.selected.value=null;
  assert.equal(t.render(pill),null);
  t.unmount(pill);
});

test('the panel follows a Session that entered a DSH worktree',async()=>{
  // DSH's live workingDirectory projection carries the entered worktree while
  // the row cwd keeps the immutable original project directory; status and
  // change-token requests must target the worktree, never the source checkout.
  const t=clientHarness();
  const pill=t.mount('shell.overlay');
  t.render(pill);await t.settle();t.render(pill);
  const worktree='/example/repo-one/.agents/worktrees/topic';
  let seen=t.calls.length;
  t.sessions.byId.one={id:'one',cwd:'/example/repo-one',projectionValues:{workingDirectory:worktree}};
  t.render(pill);await t.settle();t.render(pill);
  const followed=t.calls.slice(seen).filter(c=>c.method==='status'||c.method==='changeToken');
  assert.ok(followed.length>=2,'status and change token polled after the projection moved');
  assert.ok(followed.every(c=>c.payload.cwd===worktree),'requests target the worktree checkout');
  assert.equal(readVirtualDom(t.render(pill),node=>node.props?.className==='dgc-branch').length,1);
  seen=t.calls.length;
  t.sessions.byId.one={id:'one',cwd:'/example/repo-one',projectionValues:{workingDirectory:null}};
  t.render(pill);await t.settle();t.render(pill);
  const reverted=t.calls.slice(seen).filter(c=>c.method==='status'||c.method==='changeToken');
  assert.ok(reverted.length>=2,'polling continues after the projection cleared');
  assert.ok(reverted.every(c=>c.payload.cwd==='/example/repo-one'),'a cleared projection falls back to the original directory');
  t.unmount(pill);
});

test('Client manifest, visible Git panel, collapse and reopen use icon-only controls',async()=>{
  const t=clientHarness();
  assert.equal(t.styleTags[0].dataset.dshGitCommit,'true');
  assert.ok(t.styleTags[0].textContent.includes('body[data-ds-dark-theme] .dgc-card'));
  assert.equal(t.tabTypes.get('gitCommitSettings').id,'dsh-git-commit/settings');
  const p=t.mount('shell.overlay');
  t.render(p);
  await t.settle();
  const expanded=t.render(p);
  assert.equal(readVirtualDom(expanded,n=>n.props?.className==='dgc-branch')[0].props.title,'main');
  const commit=readVirtualDom(expanded,matchButton('Stage and commit all changes'));
  assert.equal(commit.length,1);
  assert.equal(commit[0].children[0].type,'svg','icon rather than a label');
  const settings=readVirtualDom(expanded,matchButton('Commit settings'));
  assert.equal(settings.length,1);
  assert.equal(settings[0].children[0].type,'svg');
  settings[0].props.onClick();
  assert.deepEqual(t.opened,['gitCommitSettings']);
  readVirtualDom(expanded,matchButton('Collapse Git commit'))[0].props.onClick({currentTarget:{closest:()=>({offsetTop:260})}});
  const collapsed=t.render(p);
  const git=readVirtualDom(collapsed,matchButton('Git commit'));
  assert.equal(git.length,1);
  assert.equal(git[0].props.title,'Git commit');
  assert.equal(readVirtualDom(collapsed,n=>n.props?.className==='dgc-branch').length,0);
  assert.equal(readVirtualDom(collapsed,n=>n.type==='button').length,1);
  assert.equal(collapsed.props.style.top,260,'collapse must preserve upper-right corner');
  assert.equal(collapsed.props.style.right,24);
  assert.equal(git[0].children[0].type,'svg');
  git[0].props.onClick();
  assert.equal(readVirtualDom(t.render(p),matchButton('Collapse Git commit')).length,1);
  t.unmount(p);
});

test('Non-Git workspaces open the Global tab and allow global changes without showing repository fields',async()=>{
  const t=clientHarness({initial:'two'});
  const p=t.mount('shell.overlay');
  t.render(p);await t.settle();
  const dom=t.render(p);
  assert.equal(readVirtualDom(dom,n=>n.props?.className==='dgc-no-repo').length,1);
  assert.match(textOf(dom),/Not a git repository/);
  assert.deepEqual(readVirtualDom(dom,n=>n.type==='button').map(n=>n.props['aria-label']),['Commit settings','Collapse Git commit']);
  const tab=t.mount('sidebar.right.pane.tab');t.render(tab);await t.settle();
  t.render(tab); // the repository-less effect selects Global
  const page=t.render(tab);
  assert.equal(readVirtualDom(page,matchButton('Global'))[0].props['aria-selected'],true);
  const fields=readVirtualDom(page,n=>n.type==='label').map(textOf);
  assert.match(fields.join('|'),/Model.*Global commit instruction/s);
  assert.doesNotMatch(fields.join('|'),/Repository commit instruction|Inherit global instruction/);
  assert.equal(readVirtualDom(page,n=>n.type==='input'&&n.props.type==='checkbox').length,2);
  assert.deepEqual(readVirtualDom(page,n=>n.type==='button').map(x=>x.props['aria-label']),
    ['Repository','Global']);
  const global=readVirtualDom(page,n=>n.type==='textarea')[0];
  global.props.onChange({target:{value:'Updated global'}});
  global.props.onBlur();await t.settle();
  assert.equal(t.saved.globalInstruction,'Updated global');
  assert.deepEqual(JSON.parse(JSON.stringify(t.calls.filter(c=>c.method==='saveSettings').map(c=>c.payload.patch))),
    [{globalInstruction:'Updated global'}]);
  const repoPage=switchTab(t.render,tab,'Repository');
  assert.match(textOf(repoPage),/Not a git repository/);
  assert.equal(namedSelect(repoPage,'Repository model'),undefined);
  t.unmount(p);t.unmount(tab);
});

test('Repository and Global tabs show only scoped controls and serialize independent changes',async()=>{
  const t=clientHarness();
  const p=t.mount('shell.overlay');t.render(p);await t.settle();t.render(p);
  const tab=t.mount('sidebar.right.pane.tab');t.render(tab);await t.settle();
  const page=t.render(tab);
  const tabNodes=readVirtualDom(page,n=>n.type==='button'&&n.props.role==='tab');
  assert.deepEqual(tabNodes.map(textOf),['Repository','Global']);
  assert.deepEqual(tabNodes.map(x=>x.props['aria-selected']),[true,false]);
  assert.deepEqual(tabNodes.map(x=>x.props.tabIndex),[0,-1]);
  assert.ok(namedSelect(page,'Repository model'));
  assert.equal(namedSelect(page,'Global model'),undefined);
  assert.equal(readVirtualDom(page,n=>n.type==='code')[0].children[0],'/example/repo-one');
  assert.doesNotMatch(textOf(page),/Global commit instruction|Show token details|Automatically hide/);
  assert.doesNotMatch(textOf(page),/Saved|Save settings/);
  readVirtualDom(page,n=>n.type==='input' && n.props.type==='checkbox')[0].props.onChange({target:{checked:false}});
  await t.settle();
  const area=readVirtualDom(page,n=>n.type==='textarea')[0];
  area.props.onChange({target:{value:'New repo instruction'}});
  area.props.onBlur();await t.settle();
  assert.equal(t.repoConfig.repositoryInstruction,'New repo instruction');
  assert.equal(t.repoConfig.inheritGlobal,false);
  const globalPage=switchTab(t.render,tab,'Global');
  assert.equal(namedSelect(globalPage,'Repository model'),undefined);
  assert.ok(namedSelect(globalPage,'Global model'));
  assert.equal(readVirtualDom(globalPage,n=>n.type==='textarea').length,1);
  assert.equal(readVirtualDom(globalPage,n=>n.type==='input'&&n.props.type==='checkbox').length,2);
  assert.equal(readVirtualDom(globalPage,matchButton('Reset floating window position')).length,0,
    'position reset is no longer duplicated in sidebar settings');
  assert.doesNotMatch(textOf(globalPage),/Repository commit instruction|Inherit global instruction/);
  assert.deepEqual(JSON.parse(JSON.stringify(t.calls.filter(c=>c.method==='saveSettings').map(c=>c.payload.patch))),
    [{inheritGlobal:false},{repositoryInstruction:'New repo instruction'}]);
  t.unmount(tab);t.unmount(p);
  const failing=clientHarness({failSave:true});
  const fp=failing.mount('shell.overlay');failing.render(fp);await failing.settle();failing.render(fp);
  const ft=failing.mount('sidebar.right.pane.tab');failing.render(ft);await failing.settle();
  const textarea=readVirtualDom(failing.render(ft),n=>n.type==='textarea')[0];
  textarea.props.onChange({target:{value:'Failure'}});
  textarea.props.onBlur();await failing.settle();
  assert.match(textOf(failing.render(ft)),/Failed to save settings: Permission denied/);
  failing.unmount(ft);failing.unmount(fp);
});

test('switching workspaces while Global tab is active does not dereference an unloaded settings form',async()=>{
  const t=clientHarness();
  const p=t.mount('shell.overlay');t.render(p);await t.settle();t.render(p);
  const tab=t.mount('sidebar.right.pane.tab');t.render(tab);await t.settle();
  switchTab(t.render,tab,'Global');
  t.selected.value='two';t.render(p);
  assert.doesNotThrow(()=>t.render(tab)); // starts loading the new workspace
  assert.doesNotThrow(()=>t.render(tab)); // Global content must not access null form
  await t.settle();
  t.render(tab);
  const loaded=t.render(tab);
  assert.equal(readVirtualDom(loaded,matchButton('Global'))[0].props['aria-selected'],true);
  assert.ok(namedSelect(loaded,'Global model'));
  assert.match(textOf(switchTab(t.render,tab,'Repository')),/Not a git repository/);
  t.unmount(tab);t.unmount(p);
});

test('scope tabs support keyboard focus movement',async()=>{
  const t=clientHarness();const p=t.mount('shell.overlay');t.render(p);await t.settle();t.render(p);
  const tab=t.mount('sidebar.right.pane.tab');t.render(tab);await t.settle();
  const repoButton=readVirtualDom(t.render(tab),matchButton('Repository'))[0];
  let prevented=false, focused=false;
  repoButton.props.onKeyDown({key:'ArrowRight',preventDefault(){prevented=true;},
    currentTarget:{parentElement:{querySelector(){return {focus(){focused=true;}}}}}});
  assert.equal(prevented,true);assert.equal(focused,true);
  assert.equal(readVirtualDom(t.render(tab),matchButton('Global'))[0].props['aria-selected'],true);
  const globalButton=readVirtualDom(t.render(tab),matchButton('Global'))[0];
  globalButton.props.onKeyDown({key:'Home',preventDefault(){},
    currentTarget:{parentElement:{querySelector(){return {focus(){}}}}}});
  assert.equal(readVirtualDom(t.render(tab),matchButton('Repository'))[0].props['aria-selected'],true);
  t.unmount(tab);t.unmount(p);
});

test('repository selector inherits live global label with a stable value, and overrides only its own scope', async()=>{
  const t=clientHarness({initialGlobalModel:{provider:'mock',model:'m'},
    dshDefaultModel:{provider:'mock',model:'alt'}});
  const p=t.mount('shell.overlay');t.render(p);await t.settle();t.render(p);
  const tab=t.mount('sidebar.right.pane.tab');t.render(tab);await t.settle();
  let page=t.render(tab);
  let selector=namedSelect(page,'Repository model');
  assert.equal(selector.props.value,'inherit-global');
  assert.equal(readVirtualDom(selector,node=>node.type==='option')[0].props.value,'inherit-global');
  assert.match(textOf(selector),/Inherit Global \(Mock \/ M\)/);
  selector.props.onChange({target:{value:'mock\talt'}});
  await t.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(t.repoConfig.repositoryModel)),{provider:'mock',model:'alt'});
  assert.deepEqual(t.saved.model,{provider:'mock',model:'m'});
  page=t.render(tab);
  assert.equal(namedSelect(page,'Repository model').props.value,'mock\talt');
  page=switchTab(t.render,tab,'Global');
  assert.equal(namedSelect(page,'Global model').props.value,'mock\tm');
  namedSelect(page,'Global model').props.onChange({target:{value:''}});
  await t.settle();
  assert.equal(t.saved.model,null);
  page=switchTab(t.render,tab,'Repository');
  selector=namedSelect(page,'Repository model');
  assert.match(textOf(selector),/Inherit Global \(Mock \/ Alt\)/,
    'label tracks resolved DSH default when the global override is cleared');
  assert.equal(selector.props.value,'mock\talt','repository override survives global changes');
  selector.props.onChange({target:{value:'inherit-global'}});
  await t.settle();
  assert.equal(t.repoConfig.repositoryModel,null);
  page=t.render(tab);
  assert.equal(namedSelect(page,'Repository model').props.value,'inherit-global');
  assert.match(textOf(namedSelect(page,'Repository model')),/Inherit Global \(Mock \/ Alt\)/);
  assert.deepEqual(JSON.parse(JSON.stringify(t.calls.filter(c=>c.method==='saveSettings').map(c=>c.payload.patch))),[
    {repositoryModel:{provider:'mock',model:'alt'}},{model:null},{repositoryModel:null},
  ]);
  t.unmount(tab);t.unmount(p);
});

test('repository inheritance label uses first catalog model if no DSH default is exposed',async()=>{
  const t=clientHarness();
  const p=t.mount('shell.overlay');t.render(p);await t.settle();t.render(p);
  const tab=t.mount('sidebar.right.pane.tab');t.render(tab);await t.settle();
  const page=t.render(tab);
  assert.match(textOf(namedSelect(page,'Repository model')),/Inherit Global \(Mock \/ M\)/);
  t.unmount(tab);t.unmount(p);
});

test('Collapsed Git button drags without expanding, and click preserves upper-right anchor', async () => {
  const t=clientHarness();
  const p=t.mount('shell.overlay');
  t.render(p); await t.settle();
  let expanded=t.render(p);
  const fold=readVirtualDom(expanded,matchButton('Collapse Git commit'))[0];
  fold.props.onClick({currentTarget:{closest:()=>({offsetTop:310})}});
  let collapsed=t.render(p);
  assert.equal(collapsed.props.style.top,310);
  assert.equal(collapsed.props.style.right,24);
  let icon=readVirtualDom(collapsed,matchButton('Git commit'))[0];
  const root={offsetTop:310};
  const currentTarget={closest:()=>root,setPointerCapture:()=>{},releasePointerCapture:()=>{}};
  const down={button:0,isPrimary:true,pointerId:7,clientX:100,clientY:180,currentTarget};
  icon.props.onPointerDown(down);
  icon.props.onPointerMove({...down,clientX:80,clientY:207});
  const moved=t.render(p);
  assert.equal(moved.props.style.top,337);
  assert.equal(moved.props.style.right,44);
  icon.props.onPointerUp({...down,clientX:80,clientY:207});
  icon.props.onClick();
  assert.equal(readVirtualDom(t.render(p),matchButton('Git commit')).length,1,'release click after drag must not unfold');
  // A subsequent normal click has <4px movement and does unfold.
  collapsed=t.render(p);
  icon=readVirtualDom(collapsed,matchButton('Git commit'))[0];
  icon.props.onPointerDown({...down,clientX:140,clientY:205});
  icon.props.onPointerMove({...down,clientX:141,clientY:206});
  icon.props.onPointerUp({...down,clientX:141,clientY:206});
  icon.props.onClick();
  expanded=t.render(p);
  assert.equal(readVirtualDom(expanded,matchButton('Collapse Git commit')).length,1);
  assert.equal(expanded.props.style.top,337);
  assert.equal(expanded.props.style.right,44);
  // Repeated collapse after dragging does not jump down to the original bottom anchor.
  readVirtualDom(expanded,matchButton('Collapse Git commit'))[0].props.onClick({currentTarget:{closest:()=>({offsetTop:337})}});
  assert.equal(t.render(p).props.style.top,337);
  t.unmount(p);
});

test('Non-Git panel folds to crossed Git icon, drags and respects automatic hide from settings', async () => {
  const t=clientHarness({initial:'two'});
  const p=t.mount('shell.overlay');
  t.render(p);await t.settle();
  let expanded=t.render(p);
  assert.match(textOf(expanded),/Not a git repository/);
  assert.deepEqual(readVirtualDom(expanded,n=>n.type==='button').map(n=>n.props['aria-label']),['Commit settings','Collapse Git commit']);
  readVirtualDom(expanded,matchButton('Collapse Git commit'))[0].props.onClick({currentTarget:{closest:()=>({offsetTop:246})}});
  let compact=t.render(p);
  assert.equal(compact.props.style.top,246);
  assert.equal(readVirtualDom(compact,n=>n.props?.className==='dgc-git-cross').length,1);
  assert.equal(readVirtualDom(compact,matchButton('Git commit')).length,1);
  const button=readVirtualDom(compact,matchButton('Git commit'))[0];
  const currentTarget={closest:()=>({offsetTop:246,offsetWidth:44,offsetHeight:44,offsetParent:{clientWidth:800,clientHeight:600,getBoundingClientRect:()=>({left:0,top:0})}}),setPointerCapture(){},releasePointerCapture(){}};
  const mouse={button:0,isPrimary:true,pointerId:8,clientX:180,clientY:260,currentTarget};
  button.props.onPointerDown(mouse);
  button.props.onPointerMove({...mouse,clientX:210,clientY:235});
  button.props.onPointerUp({...mouse,clientX:210,clientY:235});
  button.props.onClick();
  compact=t.render(p);
  assert.equal(compact.props.style.top,221);
  assert.equal(compact.props.style.right,6,'right edge should remain within measured container');
  assert.equal(readVirtualDom(compact,n=>n.props?.className==='dgc-git-cross').length,1);

  // The settings tab can remain open after navigating to a non-Git directory.
  const tab=t.mount('sidebar.right.pane.tab');t.render(tab);await t.settle();
  const page=switchTab(t.render,tab,'Global');
  const hide=readVirtualDom(page,n=>n.type==='input'&&n.props.type==='checkbox');
  assert.equal(hide.length,2);
  assert.equal(hide[0].props.checked,false,'new setting defaults to disabled');
  hide[0].props.onChange({target:{checked:true}});
  assert.equal(t.render(p),null,'Non-Git floating panel hides immediately');
  await t.settle();
  assert.equal(t.saved.autoHideNonGit,true);
  const patches=t.calls.filter(c=>c.method==='saveSettings'&&'autoHideNonGit' in c.payload.patch).map(c=>c.payload.patch);
  assert.deepEqual(JSON.parse(JSON.stringify(patches)),[{autoHideNonGit:true}]);

  // Return to a Git Session: even with hide enabled the compact Git icon reappears without a cross.
  t.selected.value='one';t.render(p);await t.settle();
  const gitCompact=t.render(p);
  assert.notEqual(gitCompact,null);
  assert.equal(readVirtualDom(gitCompact,n=>n.props?.className==='dgc-git-cross').length,0);
  t.selected.value='two';t.render(p);await t.settle();
  assert.equal(t.render(p),null);
  t.unmount(tab);t.unmount(p);

  const persisted=clientHarness({initial:'two',initialHide:true});
  const persistedPill=persisted.mount('shell.overlay');persisted.render(persistedPill);await persisted.settle();
  assert.equal(persisted.render(persistedPill),null,'restarting Client honors persisted preference');
  persisted.unmount(persistedPill);
});

test('Branch tooltip uses full name, and icon action sizing plus max width are constrained',async()=>{
  const fullBranch='feature/very-long-branch-name-for-refactoring-with-extra-details';
  const t=clientHarness({branchName:fullBranch});
  const p=t.mount('shell.overlay');t.render(p);await t.settle();
  const branch=readVirtualDom(t.render(p),n=>n.props?.className==='dgc-branch')[0];
  assert.equal(branch.props.title,fullBranch);
  assert.equal(branch.props.title,textOf(branch),'tooltip contains the complete branch, even when CSS truncates it');
  assert.notEqual(branch.props.title,'/example/repo-one');
  const css=t.styleTags[0].textContent;
  assert.match(css,/\.dgc-card\{[^}]*width:max-content;min-width:102px;max-width:none/);
   assert.match(css,/\.dgc-numbers\{[^}]*width:max-content;max-width:100%/);
   assert.match(css,/\.dgc-feedback\{[^}]*display:flex;flex-direction:column/);
   assert.doesNotMatch(css,/\.dgc-feedback\{[^}]*\bwidth:max-content/);
   assert.match(css,/\.dgc-countdown-track\{width:100%/);
   assert.match(css,/\.dgc-countdown-fill\{width:100%/);
   assert.match(css,/\.dgc-result-metrics\{[^}]*white-space:nowrap;width:max-content;max-width:none;overflow:visible;text-overflow:clip/);
  assert.match(css,/\.dgc-actions \.dgc-primary,\.dgc-actions \.dgc-secondary\{[^}]*width:36px;height:36px/);
  assert.match(css,/\.dgc-actions\{[^}]*justify-content:flex-start/);
  t.unmount(p);
});


test('successful commit shows only monospaced summary, ordinary-font subject, optional monospaced metrics, and ten-second countdown',async()=>{
  const t=clientHarness({initialShowTokens:true,initialColor:'#ec8400'});
  const pill=t.mount('shell.overlay');
  t.render(pill);await t.settle();t.render(pill);
  const button=readVirtualDom(t.render(pill),matchButton('Stage and commit all changes'))[0];
  await button.props.onClick();
  // The Host cannot address the Agent inbox without the Session; a payload of
  // {cwd} alone silently drops the model-visible commit notice.
  const commitCall=t.calls.find(call=>call.method==='commit');
  assert.equal(commitCall.payload.sessionId,'one','the Host addresses the Agent inbox by Session id');
  assert.equal(commitCall.payload.cwd,'/example/repo-one');
  const shown=t.render(pill);
  const head=readVirtualDom(shown,n=>n.props?.className==='dgc-result-head');
  const subject=readVirtualDom(shown,n=>n.props?.className==='dgc-result-subject');
  const metrics=readVirtualDom(shown,n=>n.props?.className==='dgc-result-metrics');
  assert.equal(head.length,1);
  assert.equal(textOf(head[0]).replace(/\s+/g,' ').trim(),'Committed e9f98bd · +268 −141');
   assert.equal(readVirtualDom(head[0],n=>n.props?.className==='dgc-add').length,1);
   assert.equal(readVirtualDom(head[0],n=>n.props?.className==='dgc-del').length,1);
  assert.equal(textOf(subject[0]),'feat(ui): show a commit summary');
  assert.doesNotMatch(textOf(shown),/Body: intentionally hidden/);
  assert.equal(textOf(metrics[0]),'↓ 12,450 ↑ 680 | 0.71s · 91.2t/s');
  const color=readVirtualDom(shown,n=>n.props?.className==='dgc-countdown-fill');
  assert.equal(color.length,1);
  assert.equal(color[0].props.style.backgroundColor,'#ec8400');
  assert.match(t.styleTags[0].textContent,/\.dgc-result-head\{[^}]*ui-monospace/);
  assert.match(t.styleTags[0].textContent,/\.dgc-result-subject\{[^}]*system-ui/);
  assert.match(t.styleTags[0].textContent,/\.dgc-result-metrics\{[^}]*ui-monospace/);
   assert.match(t.styleTags[0].textContent,/@keyframes dgc-spin/);
  assert.match(t.styleTags[0].textContent,/@keyframes dgc-countdown\{from\{transform:scaleX\(1\)\}to\{transform:scaleX\(0\)\}\}/);
  t.fireExpiry();
  assert.equal(readVirtualDom(t.render(pill),n=>n.props?.className==='dgc-feedback').length,0,
    'ten-second timer must remove all success details and progress');
  t.unmount(pill);
});

test('success notice hover pauses dismissal and progress, then resumes remaining duration',async()=>{
  const t=clientHarness({initialShowTokens:true,fakeNow:100000});
  const pill=t.mount('shell.overlay');
  t.render(pill);await t.settle();t.render(pill);
  const press=readVirtualDom(t.render(pill),matchButton('Stage and commit all changes'))[0];
  await press.props.onClick();
  const card=readVirtualDom(t.render(pill),node=>node.props?.className==='dgc-card')[0];
  const bar=()=>readVirtualDom(t.render(pill),node=>node.props?.className==='dgc-countdown-fill')[0];
  assert.equal(bar().props.style.animationPlayState,'running');
  t.advanceTime(3750);
  card.props.onMouseEnter();
  assert.equal(bar().props.style.animationPlayState,'paused');
  assert.equal(bar().props.style.animationDelay,undefined,
    'never rewrite the underlying animation timeline during hover');
  t.fireExpiry(); // the original 10s timer was cancelled on hover
  t.advanceTime(30000);
  assert.equal(readVirtualDom(t.render(pill),node=>node.props?.className==='dgc-feedback').length,1);
  card.props.onMouseLeave();
  assert.equal(bar().props.style.animationPlayState,'running');
  assert.equal(bar().props.style.animationDelay,undefined,
    'resuming the same CSS timeline must not re-seek with a negative delay');
  t.fireExpiry(); // remaining 6250ms
  assert.equal(readVirtualDom(t.render(pill),node=>node.props?.className==='dgc-feedback').length,0);
  t.unmount(pill);
});

test('success notice starts paused if the cursor is already over the card',async()=>{
  const t=clientHarness({fakeNow:100000});
  const pill=t.mount('shell.overlay');
  t.render(pill);await t.settle();t.render(pill);
  const card=readVirtualDom(t.render(pill),node=>node.props?.className==='dgc-card')[0];
  card.props.onMouseEnter();
  await readVirtualDom(t.render(pill),matchButton('Stage and commit all changes'))[0].props.onClick();
  const bar=()=>readVirtualDom(t.render(pill),node=>node.props?.className==='dgc-countdown-fill')[0];
  assert.equal(bar().props.style.animationPlayState,'paused');
  t.fireExpiry();
  assert.equal(readVirtualDom(t.render(pill),node=>node.props?.className==='dgc-feedback').length,1);
  card.props.onMouseLeave();
  assert.equal(bar().props.style.animationPlayState,'running');
  t.fireExpiry();
  assert.equal(readVirtualDom(t.render(pill),node=>node.props?.className==='dgc-feedback').length,0);
  t.unmount(pill);
});

test('bundle-detail reset works without an active session and follows DSH language',async()=>{
  const t=clientHarness({initial:null,initialPosition:{right:325,top:210}});
  const detail=t.mount('plugins.bundle.config');
  let page=t.render(detail,{view:'page'});
  assert.equal(t.slotEntries.get('plugins.bundle.config')?.key,'@ibobbyts/dsh-git-commit');
  assert.equal(readVirtualDom(page,matchButton('Reset floating window position')).length,1);
  t.locale.setLocale('zh');
  page=t.render(detail,{view:'page'});
  const reset=readVirtualDom(page,matchButton('恢复浮窗默认位置'))[0];
  assert.ok(reset,'plugin-detail button updates when the host locale switches');
  reset.props.onClick();
  await t.settle();
  assert.equal(t.saved.floatingPosition,null);
  const saves=t.calls.filter(x=>x.method==='saveSettings'&&'floatingPosition' in x.payload.patch);
  assert.equal(saves.length,1);
  assert.equal(saves[0].payload.cwd,undefined,
    'global reset must work without any active Git repository/session');
  t.unmount(detail);
});

test('repeated hover cycles never seek the progress animation or exhaust its track',async()=>{
  const t=clientHarness({initialShowTokens:true,fakeNow:200000});
  const pill=t.mount('shell.overlay');
  t.render(pill);await t.settle();t.render(pill);
  await readVirtualDom(t.render(pill),matchButton('Stage and commit all changes'))[0].props.onClick();
  const card=readVirtualDom(t.render(pill),n=>n.props?.className==='dgc-card')[0];
  const bar=()=>readVirtualDom(t.render(pill),n=>n.props?.className==='dgc-countdown-fill')[0];
  const track=()=>readVirtualDom(t.render(pill),n=>n.props?.className==='dgc-countdown-track');
  const initialKey=readVirtualDom(t.render(pill),n=>n.props?.className==='dgc-feedback')[0].props.key;
  for(let i=0;i<7;i++){
    t.advanceTime(200);
    card.props.onMouseEnter();
    let state=bar().props.style;
    assert.equal(state.animationPlayState,'paused');
    assert.equal(state.animationDelay,undefined,
      'negative delay must never be recomputed on hover');
    assert.equal(track().length,1);
    t.advanceTime(2500);
    card.props.onMouseLeave();
    state=bar().props.style;
    assert.equal(state.animationPlayState,'running');
    assert.equal(state.animationDelay,undefined);
    assert.equal(track().length,1);
    const current=readVirtualDom(t.render(pill),n=>n.props?.className==='dgc-feedback')[0];
    assert.equal(current.props.key,initialKey,'the animation-bearing DOM node retains identity');
  }
  t.fireExpiry();
  assert.equal(track().length,0,'dismissal occurs only after unhovered time elapses');
  t.unmount(pill);
});

test('settings automatically persist Show token details and Countdown color, synchronized with floating panel',async()=>{
  const t=clientHarness();
  const pill=t.mount('shell.overlay');t.render(pill);await t.settle();t.render(pill);
  const tab=t.mount('sidebar.right.pane.tab');t.render(tab);await t.settle();
  let form=switchTab(t.render,tab,'Global');
  const tokenLabel=readVirtualDom(form,n=>n.type==='label'&&textOf(n).includes('Show token details'))[0];
  assert.equal(tokenLabel.children[0].props.checked,false);
  tokenLabel.children[0].props.onChange({target:{checked:true}});
  form=t.render(tab);
  const colorInput=readVirtualDom(form,n=>n.type==='input'&&n.props.type==='color')[0];
  assert.equal(colorInput.props.value,'#f59e0b');
  colorInput.props.onChange({target:{value:'#11AA33'}});
  await t.settle();
  assert.equal(t.saved.showTokenDetails,true);
  assert.equal(t.saved.countdownColor,'#11AA33');
  assert.deepEqual(JSON.parse(JSON.stringify(t.calls.filter(c=>c.method==='saveSettings').map(c=>c.payload.patch))),
    [{showTokenDetails:true},{countdownColor:'#11AA33'}]);
  // No old Save button or new success notice.
  assert.doesNotMatch(textOf(t.render(tab)),/Saved|Save settings/);
  await readVirtualDom(t.render(pill),matchButton('Stage and commit all changes'))[0].props.onClick();
  const showing=t.render(pill);
  assert.equal(readVirtualDom(showing,n=>n.props?.className==='dgc-result-metrics').length,1);
  assert.equal(readVirtualDom(showing,n=>n.props?.className==='dgc-countdown-fill')[0].props.style.backgroundColor,'#11aa33');
  // Changing the checkbox immediately removes only the optional metrics line.
  const checkbox=readVirtualDom(t.render(tab),n=>n.type==='label'&&textOf(n).includes('Show token details'))[0].children[0];
  checkbox.props.onChange({target:{checked:false}});
  assert.equal(readVirtualDom(t.render(pill),n=>n.props?.className==='dgc-result-metrics').length,0);
  assert.equal(readVirtualDom(t.render(pill),n=>n.props?.className==='dgc-result-head').length,1);
  t.unmount(tab);t.unmount(pill);
});

test('commit confirmation remains two lines without tokens when details disabled, and expires after ten seconds',async()=>{
  const t=clientHarness();
  const pill=t.mount('shell.overlay');t.render(pill);await t.settle();t.render(pill);
  await readVirtualDom(t.render(pill),matchButton('Stage and commit all changes'))[0].props.onClick();
  const shown=t.render(pill);
  assert.equal(readVirtualDom(shown,n=>n.props?.className==='dgc-result-head').length,1);
  assert.equal(readVirtualDom(shown,n=>n.props?.className==='dgc-result-subject').length,1);
  assert.equal(readVirtualDom(shown,n=>n.props?.className==='dgc-result-metrics').length,0);
  assert.equal(readVirtualDom(shown,n=>n.props?.className==='dgc-countdown-fill')[0].props.style.backgroundColor,'#f59e0b');
  t.fireExpiry();
  assert.equal(readVirtualDom(t.render(pill),n=>n.props?.className==='dgc-feedback').length,0);
  t.unmount(pill);
});


test('expanded panel drags from dividers and gaps without capturing text or controls',async()=>{
  const cwd='/example/repo-one';
  const t=clientHarness({simulateDom:true,subrepositories:{[cwd]:[{root:cwd+'/child',name:'child',relativePath:'child'}]},
    includeSubrepositories:{[cwd]:true}});
  const p=t.mount('shell.overlay');t.render(p);await t.settle();t.render(p);await t.settle();
  const dom=t.render(p);
  const card=readVirtualDom(dom,n=>n.props?.className==='dgc-card dgc-card-multi')[0];
  const divider=readVirtualDom(card,n=>n.type==='hr')[0];
  const settings=readVirtualDom(card,matchButton('Commit settings'))[0];
  const marked=readVirtualDom(card,n=>n.props?.['data-dgc-panel-text']!==undefined);
  assert.deepEqual(marked.map(textOf),['main','+268','−141','child','main','+268','−141']);
  assert.equal(readVirtualDom(card,n=>n.props?.className==='dgc-grip').length,0);
  let captured=0,prevented=0;
  const currentTarget={closest:()=>dom.props.ref.current,setPointerCapture(){captured++;},releasePointerCapture(){}};
  const start={button:0,isPrimary:true,pointerId:19,clientX:300,clientY:300,currentTarget,preventDefault(){prevented++;}};
  const press=(node,selector,override={})=>card.props.onPointerDown({...start,...override,target:{closest(query){
    return query.split(', ').includes(selector) ? node : null;
  }}});
  for(const node of marked) press(node,'[data-dgc-panel-text]');
  press(settings,'button'); // closest() also covers the button's nested icon.
  press(divider,'hr',{button:2});
  press(divider,'hr',{isPrimary:false});
  card.props.onPointerMove({...start,clientX:275,clientY:265});
  assert.equal(t.render(p).props.style.top,undefined);
  assert.equal(captured,0);
  assert.equal(prevented,0);
  settings.props.onClick();
  assert.equal(t.opened.length,1);

  press(divider,'hr');
  card.props.onPointerMove({...start,clientX:299,clientY:299});
  assert.equal(t.render(p).props.style.top,undefined,'small movements do not drag the panel');
  card.props.onPointerCancel({...start,pointerId:20});
  card.props.onPointerMove({...start,clientX:275,clientY:265});
  card.props.onLostPointerCapture(start);
  card.props.onPointerUp(start);
  await t.settle();
  assert.equal(t.render(p).props.style.right,49);
  assert.equal(t.render(p).props.style.top,347);
  assert.equal(captured,1);
  assert.equal(prevented,1);
  assert.equal(t.calls.filter(x=>x.method==='saveSettings'&&'floatingPosition' in x.payload.patch).length,1);
  t.unmount(p);
});

test('floating panel is clamped on all four sides using actual parent dimensions and persists completed drags',async()=>{
  const t=clientHarness({simulateDom:true});
  const p=t.mount('shell.overlay');t.render(p);await t.settle();
  t.render(p);
  const card=readVirtualDom(t.render(p),n=>n.props?.className==='dgc-card')[0];
  const root={offsetTop:382,offsetWidth:180,offsetHeight:120,offsetParent:t.container};
  const el={closest:()=>root,setPointerCapture(){},releasePointerCapture(){}};
  const start={button:0,isPrimary:true,pointerId:40,clientX:300,clientY:300,currentTarget:el,
    target:{closest:()=>null},preventDefault(){}};
  card.props.onPointerDown(start);
  card.props.onPointerMove({...start,clientX:-9999,clientY:-9999});
  let rootDom=t.render(p);
  assert.equal(rootDom.props.style.right,614,'left limit = 800-180-6');
  assert.equal(rootDom.props.style.top,6,'top limit');
  card.props.onPointerMove({...start,clientX:9999,clientY:9999});
  rootDom=t.render(p);
  assert.equal(rootDom.props.style.right,6,'right limit');
  assert.equal(rootDom.props.style.top,474,'bottom limit = 600-120-6');
  card.props.onPointerUp(start);
  await t.settle();
  const saves=t.calls.filter(x=>x.method==='saveSettings'&&'floatingPosition' in x.payload.patch);
  assert.equal(saves.length,1,'one write per completed drag, not per pointer frame');
  assert.deepEqual(JSON.parse(JSON.stringify(saves[0].payload.patch.floatingPosition)),{right:6,top:474});
  assert.deepEqual(JSON.parse(JSON.stringify(t.saved.floatingPosition)),{right:6,top:474});
  t.unmount(p);
});

test('saved position hydrates on next mount; resize snaps inside viewport and reset button returns default',async()=>{
  const t=clientHarness({simulateDom:true,initialPosition:{right:230,top:280}});
  const pill=t.mount('shell.overlay');t.render(pill);await t.settle();
  let dom=t.render(pill);
  assert.equal(dom.props.style.right,230);
  assert.equal(dom.props.style.top,280);
  t.resize(330,210);
  dom=t.render(pill);
  assert.equal(dom.props.style.right,144,'left is 6px inside the smaller container');
  assert.equal(dom.props.style.top,84,'bottom is 6px inside the smaller container');
  await t.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(t.saved.floatingPosition)),{right:144,top:84});
  const settings=t.mount('sidebar.right.pane.tab');t.render(settings);await t.settle();
  assert.equal(readVirtualDom(switchTab(t.render,settings,'Global'),
    matchButton('Reset floating window position')).length,0,'sidebar must not contain the button');
  assert.equal(t.slotEntries.get('plugins.bundle.config')?.key,manifest.name,
    'the plugin detail config slot must be keyed by its exact npm package name');
  const detail=t.mount('plugins.bundle.config');
  assert.equal(t.render(detail,{view:'summary'}),null,'bundle list view stays compact');
  const button=readVirtualDom(t.render(detail,{view:'page'}),
    matchButton('Reset floating window position'))[0];
  assert.ok(button,'native Plugins bundle details page exposes position reset');
  button.props.onClick();
  await t.settle();
  assert.equal(t.saved.floatingPosition,null,'reset persists default marker');
  dom=t.render(pill);
  assert.equal(dom.props.style.bottom,98);
  assert.equal(dom.props.style.right,24);
  // On a short window the default bottom anchor can put the panel above the top;
  // the next measured size-change event must keep it visible.
  t.resize(250,90);
  dom=t.render(pill);
  assert.ok(dom.props.style.top>=6,'default is re-clamped if it does not fit');
  t.unmount(pill);t.unmount(settings);t.unmount(detail);
});

test('push follows commit, merge uses a single dual-icon button, and all three timers are independent', async () => {
  const t = clientHarness({branchName:'feature/actions',defaultBranch:'trunk',fakeNow:100000});
  const pill = t.mount('shell.overlay');t.render(pill);await t.settle();
  let dom = t.render(pill);
  assert.equal(readVirtualDom(dom,matchButton('Push commits')).length,0);
  const merge = readVirtualDom(dom,matchButton('Merge and delete branch'))[0];
  assert.equal(readVirtualDom(merge,n=>n.type==='svg').length,2);
  await readVirtualDom(dom,matchButton('Stage and commit all changes'))[0].props.onClick();
  dom=t.render(pill);
  const actions=readVirtualDom(dom,n=>n.props?.className==='dgc-line dgc-actions')[0];
  assert.deepEqual(readVirtualDom(actions,n=>n.type==='button').map(n=>n.props['aria-label']),
    ['Stage and commit all changes','Push commits','Merge and delete branch','Commit settings']);
  t.advanceTime(2000);
  await readVirtualDom(dom,matchButton('Push commits'))[0].props.onClick();
  dom=t.render(pill);
  assert.equal(readVirtualDom(dom,n=>n.props?.role==='progressbar').length,2);
  assert.equal(readVirtualDom(dom,n=>n.props?.className==='dgc-feedback-divider').length,1);
  const pushMessage=readVirtualDom(dom,n=>n.type==='div' && textOf(n)==='Push succeeded')[0];
  assert.equal(pushMessage.props.className,'dgc-result-subject','push success reuses the commit message style');
  t.advanceTime(2000);
  await readVirtualDom(dom,matchButton('Merge and delete branch'))[0].props.onClick();
  dom=t.render(pill);
  assert.equal(readVirtualDom(dom,n=>n.props?.role==='progressbar').length,3);
  assert.equal(readVirtualDom(dom,n=>n.props?.className==='dgc-feedback-divider').length,2);
  assert.match(textOf(dom),/Merged feature\/actions into trunk/);
  const mergeMessage=readVirtualDom(dom,n=>n.props?.className==='dgc-result-subject dgc-result-subject-wrap')[0];
  assert.match(textOf(mergeMessage),/Merged feature\/actions into trunk/);
  assert.match(t.styleTags[0].textContent,/\.dgc-result-subject-wrap\{white-space:normal;overflow:visible;text-overflow:clip\}/,
    'merge success shares the push typography with only a wrapping override');
  t.fireFirstExpiry();dom=t.render(pill);
  assert.doesNotMatch(textOf(dom),/Committed e9f98bd/);
  assert.match(textOf(dom),/Push succeeded/);
  assert.equal(readVirtualDom(dom,n=>n.props?.role==='progressbar').length,2);
  assert.equal(readVirtualDom(dom,n=>n.props?.className==='dgc-feedback-divider').length,1);
  t.fireFirstExpiry();dom=t.render(pill);
  assert.doesNotMatch(textOf(dom),/Push succeeded/);
  assert.match(textOf(dom),/Merged feature\/actions/);
  assert.equal(readVirtualDom(dom,n=>n.props?.className==='dgc-feedback-divider').length,0);
  t.unmount(pill);
});

test('already-current push shows its own localized message with commit-message style and countdown', async () => {
  const t=clientHarness({actionResults:{push:{success:true,upToDate:true}}});
  const pill=t.mount('shell.overlay');t.render(pill);await t.settle();t.render(pill);
  await readVirtualDom(t.render(pill),matchButton('Stage and commit all changes'))[0].props.onClick();
  await readVirtualDom(t.render(pill),matchButton('Push commits'))[0].props.onClick();
  let dom=t.render(pill);
  assert.doesNotMatch(textOf(dom),/Push succeeded/);
  assert.equal(readVirtualDom(dom,n=>n.props?.className==='dgc-result-subject' && textOf(n)==='Already up to date').length,1);
  assert.equal(readVirtualDom(dom,n=>n.props?.role==='progressbar').length,2);
  t.locale.setLocale('zh');dom=t.render(pill);
  assert.match(textOf(dom),/已是最新，无需推送/);
  t.unmount(pill);
});

test('push and merge failures have separate timed alerts without clearing the commit result', async () => {
  const t=clientHarness({branchName:'feature/actions',actionResults:{
    push:{success:false,error:'remote rejected'},mergeAndDelete:{success:false,error:'merge conflict; source retained'},
  }});
  const pill=t.mount('shell.overlay');t.render(pill);await t.settle();t.render(pill);
  await readVirtualDom(t.render(pill),matchButton('Stage and commit all changes'))[0].props.onClick();
  await readVirtualDom(t.render(pill),matchButton('Push commits'))[0].props.onClick();
  await readVirtualDom(t.render(pill),matchButton('Merge and delete branch'))[0].props.onClick();
  let dom=t.render(pill);
  assert.match(textOf(dom),/Committed e9f98bd/);
  assert.match(textOf(dom),/Push failed: remote rejected/);
  assert.match(textOf(dom),/Merge and delete failed: merge conflict/);
  assert.equal(readVirtualDom(dom,n=>n.props?.role==='alert').length,2);
  assert.equal(readVirtualDom(dom,n=>n.props?.role==='progressbar').length,3);
  const card=readVirtualDom(dom,n=>n.props?.className==='dgc-card')[0];
  card.props.onMouseEnter();dom=t.render(pill);
  assert.ok(readVirtualDom(dom,n=>n.props?.className==='dgc-countdown-fill').every(n=>n.props.style.animationPlayState==='paused'));
  t.fireExpiry();assert.equal(readVirtualDom(t.render(pill),n=>n.props?.role==='progressbar').length,3);
  card.props.onMouseLeave();t.render(pill);t.fireExpiry();
  assert.equal(readVirtualDom(t.render(pill),n=>n.props?.role==='progressbar').length,0);
  t.unmount(pill);
});

test('default branches hide merge action and late follow-up responses do not leak into another session', async () => {
  for (const name of ['main','master','trunk']) {
    const t=clientHarness({branchName:name,defaultBranch:name});
    const pill=t.mount('shell.overlay');t.render(pill);await t.settle();
    assert.equal(readVirtualDom(t.render(pill),matchButton('Merge and delete branch')).length,0);
    t.unmount(pill);
  }
  let release;
  const t=clientHarness({actionResults:{push:()=>new Promise(resolve=>{release=resolve;})}});
  const pill=t.mount('shell.overlay');t.render(pill);await t.settle();t.render(pill);
  await readVirtualDom(t.render(pill),matchButton('Stage and commit all changes'))[0].props.onClick();
  const push=readVirtualDom(t.render(pill),matchButton('Push commits'))[0];
  const pending=push.props.onClick();
  const duplicate=push.props.onClick();await duplicate;
  assert.equal(t.calls.filter(c=>c.method==='push').length,1);
  assert.equal(readVirtualDom(t.render(pill),matchButton('Pushing…'))[0].props.disabled,true);
  t.selected.value='two';t.render(pill);await t.settle();
  release({success:true});await pending;t.render(pill);
  t.selected.value='one';t.render(pill);await t.settle();
  assert.doesNotMatch(textOf(t.render(pill)),/Push succeeded/);
  t.unmount(pill);
});

test('Git workspaces show discovered child rows by default and disambiguate repeated names', async () => {
  const cwd = '/example/repo-one';
  const entries = ['apps/tool', 'other/tool', 'deep/unique'].map(relativePath => ({
    root: cwd + '/' + relativePath, relativePath, name: relativePath.split('/').at(-1),
  }));
  const t = clientHarness({subrepositories:{[cwd]:entries}});
  const p = t.mount('shell.overlay'), tab = t.mount('sidebar.right.pane.tab');
  t.render(p); await t.settle(); t.render(tab); await t.settle();
  switchTab(t.render, tab, 'Repository'); await t.settle();
  const repoSettings = t.render(tab);
  assert.deepEqual(readVirtualDom(repoSettings,n=>n.type==='li').map(row => textOf(readVirtualDom(row, node => node.type === 'code')[0])), ['apps/tool','other/tool','deep/unique']);
  const toggle=readVirtualDom(repoSettings,n=>n.type==='label'&&textOf(n).includes('Include subrepositories'))[0].children[0];
  assert.equal(toggle.props.checked, true);
  const visible=t.render(p);
  assert.deepEqual(readVirtualDom(visible,n=>n.props?.className==='dgc-repository-name').map(textOf),['apps/tool','other/tool','unique']);
  assert.equal(readVirtualDom(visible,n=>n.props?.className==='dgc-repository-divider').length, entries.length + 1);
  assert.doesNotMatch(textOf(visible), /Not a git repository/);
  t.unmount(tab);t.unmount(p);
});

test('non-Git workspaces show selected repositories and batch commit only those repositories', async () => {
  const cwd = '/example/plain-directory';
  const entries = ['area-a/tool', 'area-b/tool', 'unchecked'].map(relativePath => ({
    root: cwd + '/' + relativePath, relativePath, name: relativePath.split('/').at(-1),
  }));
  const t = clientHarness({ initial: 'two', initialHide: true, branchName: 'feature', subrepositories: { [cwd]: entries },
    commitResult: ({ cwd }) => cwd === entries[0].root
      ? { success: true, status: 'success', hash: 'a1b2c3d', message: 'test: nested result', additions: 1, deletions: 0 }
      : { success: false, status: 'failure', error: 'hook rejected' },
  });
  const panel = t.mount('shell.overlay'), tab = t.mount('sidebar.right.pane.tab');
  const button = (dom, label) => readVirtualDom(dom, matchButton(label))[0];
  const panelRows = dom => readVirtualDom(dom, node => node.type === 'section' && node.props?.className === 'dgc-repository');
  const paths = dom => panelRows(dom).map(node => node.props['aria-label']);
  const refresh = async () => { await t.settle(); t.render(panel); await t.settle(); return t.render(panel); };
  t.render(panel);
  const initial = await refresh();
  assert.deepEqual(paths(initial), entries.map(entry => entry.relativePath));
  assert.equal(readVirtualDom(initial, node => node.props?.className === 'dgc-branch').length, entries.length, 'no main repository branch');
  assert.doesNotMatch(textOf(initial), /Not a git repository/);
  for (const row of panelRows(initial)) {
    assert.match(textOf(row), /feature.*\+268.*−141/);
    assert.equal(button(row, 'Stage and commit all changes').props.disabled, false);
  }
  button(initial, 'Collapse Git commit').props.onClick({ currentTarget: { closest: () => null } });
  const collapsed = t.render(panel);
  assert.equal(readVirtualDom(collapsed, node => node.props?.className === 'dgc-repository-list')[0].props.hidden, true);
  assert.equal(readVirtualDom(collapsed, node => node.props?.className === 'dgc-git-cross').length, 0);
  button(collapsed, 'Git commit').props.onClick();
  assert.deepEqual(paths(t.render(panel)), entries.map(entry => entry.relativePath));
  button(t.render(panel), 'Commit settings').props.onClick();
  assert.equal(t.opened.at(-1), 'gitCommitSettings');

  t.render(tab); await t.settle(); t.render(tab);
  switchTab(t.render, tab, 'Repository'); await t.settle();
  const check = () => readVirtualDom(t.render(tab), node => node.type === 'label' && textOf(node).includes('Include subrepositories'))[0].children[0];
  assert.equal(check().props.checked, true);
  const rows = readVirtualDom(t.render(tab), node => node.type === 'li');
  assert.deepEqual(rows.map(row => textOf(readVirtualDom(row, node => node.type === 'code')[0])), entries.map(entry => entry.relativePath));
  readVirtualDom(rows[2], node => node.type === 'input')[0].props.onChange({ target: { checked: false } });
  const selected = await refresh();
  assert.deepEqual(paths(selected), entries.slice(0, 2).map(entry => entry.relativePath));
  await button(selected, 'Commit all repositories').props.onClick();
  const requests = t.calls.filter(call => call.method === 'commit').map(call => call.payload);
  assert.deepEqual(requests.map(request => request.cwd), entries.slice(0, 2).map(entry => entry.root));
  assert.ok(requests.every(request => request.workspaceCwd === cwd && request.sessionId === 'two' && request.batch === true));
  const results = t.render(panel);
  assert.deepEqual(paths(results), entries.slice(0, 2).map(entry => entry.relativePath));
  assert.match(textOf(results), /nested result/);
  assert.match(textOf(results), /hook rejected/);

  check().props.onChange({ target: { checked: false } });
  assert.equal(await refresh(), null, 'the existing auto-hide rule applies after disabling inclusion');
  check().props.onChange({ target: { checked: true } });
  assert.deepEqual(paths(await refresh()), entries.slice(0, 2).map(entry => entry.relativePath));
  t.unmount(tab); t.unmount(panel);
});

test('inclusion toggles reuse discovery, preserve main feedback, and move the only settings button', async () => {
  const cwd = '/example/repo-one';
  const children = [{ root: cwd + '/child', name: 'child', relativePath: 'child' }];
  const result = Promise.withResolvers();
  const t = clientHarness({ subrepositories: { [cwd]: children }, includeSubrepositories: { [cwd]: false }, commitResult: () => result.promise });
  const p = t.mount('shell.overlay'), tab = t.mount('sidebar.right.pane.tab');
  t.render(p); await t.settle(); t.render(tab); await t.settle();
  const refresh = async () => { await t.settle(); t.render(p); await t.settle(); return t.render(p); };
  const settings = matchButton('Commit settings');
  const callsFor = method => t.calls.filter(call => call.method === method).length;
  const statusCalls = () => t.calls.filter(call => call.method === 'status' && call.payload.cwd === cwd).length;
  const toggle = checked => readVirtualDom(t.render(tab), node => node.type === 'label' && textOf(node).includes('Include subrepositories'))[0]
    .children[0].props.onChange({ target: { checked } });
  const original = t.render(p);
  assert.equal(readVirtualDom(original, settings).length, 1);
  const commit = readVirtualDom(original, matchButton('Stage and commit all changes'))[0].props.onClick();
  const discoveryCalls = callsFor('workspaceRepositories');
  const beforeStatus = statusCalls();

  toggle(true);
  const grouped = await refresh();
  assert.equal(callsFor('workspaceRepositories'), discoveryCalls, 'the toggle does not request a new scan');
  assert.equal(statusCalls(), beforeStatus, 'the main row was not reloaded');
  assert.equal(readVirtualDom(grouped, matchButton('Committing changes')).length, 1);
  const bar = readVirtualDom(grouped, node => node.props?.className === 'dgc-batch-bar')[0];
  assert.deepEqual(readVirtualDom(bar, node => node.type === 'button').map(node => node.props['aria-label']), ['Commit all repositories', 'Commit settings']);
  assert.equal(readVirtualDom(grouped, settings).length, 1);
  readVirtualDom(bar, settings)[0].props.onClick();
  assert.equal(t.opened.at(-1), 'gitCommitSettings');

  result.resolve({success:true,status:'success',hash:'e9f98bd',message:'test: keep feedback',additions:1,deletions:0});
  await commit;
  assert.equal(t.calls.filter(call => call.method === 'status' && call.payload.cwd === cwd).at(-1).payload.workspaceCwd, cwd);
  toggle(false);
  const ungrouped = await refresh();
  assert.equal(callsFor('workspaceRepositories'), discoveryCalls);
  assert.equal(statusCalls(), beforeStatus + 1, 'only the completed commit refreshed main status');
  assert.match(textOf(ungrouped), /keep feedback/);
  assert.equal(readVirtualDom(ungrouped, matchButton('Push commits')).length, 1);
  assert.equal(readVirtualDom(ungrouped, settings).length, 1);
  assert.equal(readVirtualDom(ungrouped, matchButton('Commit all repositories')).length, 0);
  t.unmount(tab); t.unmount(p);
});

test('the first scoped status is fetched after an older unscoped reply is discarded', async () => {
  const initial = Promise.withResolvers();
  const cwd = '/example/repo-one';
  const t = clientHarness({ fakeNow: 1000, statusResponse: (request, status) => request.workspaceCwd
    ? { ...status, branch: 'feature/status', additions: 7, deletions: 3 }
    : initial.promise });
  const panel = t.mount('shell.overlay');
  try {
    t.render(panel); await t.settle();
    assert.deepEqual(t.calls.filter(call => call.method === 'status').map(call => call.payload.workspaceCwd), [undefined]);
    // Workspace discovery has resolved; rendering applies the new scope while the old read is pending.
    t.render(panel);
    t.advanceTime(900); t.fireIntervals(900); await t.settle();
    assert.match(textOf(t.render(panel)), /feature\/status/, 'do not wait for an obsolete read');
    initial.resolve({ isRepository: true, root: cwd, branch: 'unscoped', additions: 99, deletions: 99 });
    await t.settle();
    const text = textOf(t.render(panel));
    assert.match(text, /feature\/status/);
    assert.match(text, /[+]7.*−3/);
    assert.doesNotMatch(text, /unscoped|99/);
    assert.deepEqual(t.calls.filter(call => call.method === 'status').map(call => call.payload.workspaceCwd), [undefined, cwd]);
  } finally { initial.resolve(); t.unmount(panel); }
});

test('a transient status failure keeps the last snapshot and recovers without a new change token', async () => {
  let phase = 'initial';
  const t = clientHarness({ fakeNow: 1000, statusResponse: (_request, status) => {
    if (phase === 'failed') throw new Error('temporary status failure');
    return phase === 'recovered' ? { ...status, branch: 'updated', additions: 8, deletions: 2 } : status;
  } });
  const panel = t.mount('shell.overlay');
  try {
    t.render(panel); await t.settle(); t.render(panel);
    const tick = async ms => { t.advanceTime(ms); t.fireIntervals(900); await t.settle(); return textOf(t.render(panel)); };
    phase = 'failed';
    const failed = await tick(31000);
    assert.match(failed, /main.*[+]268.*−141/);
    assert.match(failed, /temporary status failure/);
    const reads = t.calls.filter(call => call.method === 'status').length;
    const log = JSON.parse(t.storage.get('dsh-git-commit:transport-errors'));
    assert.equal(log.length, 1);
    assert.equal(log[0].operation, 'status');
    assert.equal(log[0].reason, 'transport_failed');
    assert.doesNotMatch(JSON.stringify(log), /temporary status failure|example\/repo-one/);
    phase = 'recovered';
    await tick(900);
    assert.equal(t.calls.filter(call => call.method === 'status').length, reads, 'do not retry every poll');
    const recovered = await tick(4500);
    assert.match(recovered, /updated.*[+]8.*−2/);
    assert.doesNotMatch(recovered, /temporary status failure/);
  } finally { t.unmount(panel); }
});

test('a late poll does not replace the status read after a commit', async () => {
  const poll = Promise.withResolvers();
  let reads = 0;
  const t = clientHarness({ fakeNow: 1000, statusResponse: (_request, status) => {
    if (++reads === 2) return poll.promise;
    return reads === 1 ? status : { ...status, additions: 0, deletions: 0 };
  } });
  const panel = t.mount('shell.overlay');
  try {
    t.render(panel); await t.settle(); t.render(panel);
    t.advanceTime(31000); t.fireIntervals(900); await t.settle();
    assert.equal(reads, 2, 'the scoped background query is pending');
    const stats = dom => textOf(readVirtualDom(dom, node => node.props?.className === 'dgc-numbers'));
    await readVirtualDom(t.render(panel), matchButton('Stage and commit all changes'))[0].props.onClick();
    assert.equal(reads, 3, 'the commit gets a fresh query');
    assert.match(stats(t.render(panel)), /[+]0.*−0/);
    poll.resolve({ isRepository: true, branch: 'main', additions: 268, deletions: 141 });
    await t.settle();
    assert.match(stats(t.render(panel)), /[+]0.*−0/);
  } finally { poll.resolve(); t.unmount(panel); }
});

test('initial status without a snapshot does not look like a clean worktree', async () => {
  const pending = Promise.withResolvers();
  const t = clientHarness({ statusResponse: () => pending.promise });
  const panel = t.mount('shell.overlay');
  try {
    t.render(panel); await t.settle();
    const text = textOf(t.render(panel));
    assert.match(text, /Loading…/);
    assert.doesNotMatch(text, /[+]0|−0/);
  } finally { t.unmount(panel); pending.resolve(); }
});

test('background inventory and status polls publish only changed values', async () => {
  const cwd = '/example/repo-one';
  const children = [{ root: cwd + '/child', name: 'child', relativePath: 'child' }];
  const t = clientHarness({ fakeNow: 1000, subrepositories: { [cwd]: children }, includeSubrepositories: { [cwd]: true } });
  const p = t.mount('shell.overlay'), tab = t.mount('sidebar.right.pane.tab');
  t.render(p); await t.settle(); t.render(tab); await t.settle(); t.render(p); await t.settle();
  const before = [p.stateChanges, tab.stateChanges];
  const beforeQueries = t.calls.length;
  t.advanceTime(31000);
  t.fireIntervals(30000); t.fireIntervals(900); await t.settle();
  assert.deepEqual(t.calls.slice(beforeQueries).filter(call => call.method === 'workspaceRepositories').map(call => call.payload.discover), [undefined, true]);
  assert.ok(t.calls.slice(beforeQueries).some(call => call.method === 'status'));
  assert.deepEqual([p.stateChanges, tab.stateChanges], before);

  children.push({ root: cwd + '/new-repo', name: 'new-repo', relativePath: 'new-repo' });
  t.fireIntervals(30000); await t.settle();
  assert.deepEqual([p.stateChanges, tab.stateChanges], before.map(count => count + 1));
  assert.equal(readVirtualDom(t.render(p), node => node.type === 'section' && node.props['aria-label'] === 'new-repo').length, 1);
  assert.match(textOf(t.render(tab)), /new-repo/);
  t.unmount(tab); t.unmount(p);
});

test('only checked subrepositories are shown and batched, and the last unchecked child hides the batch button', async () => {
  const cwd = '/example/repo-one';
  const entries = ['area-a/tool', 'area-b/tool'].map(relativePath => ({ root: cwd + '/' + relativePath, relativePath, name: 'tool' }));
  const t = clientHarness({ subrepositories: { [cwd]: entries }, includeSubrepositories: { [cwd]: true } });
  const p = t.mount('shell.overlay');
  let tab = t.mount('sidebar.right.pane.tab');
  t.render(p); await t.settle(); t.render(tab); await t.settle();
  const checkboxes = () => readVirtualDom(t.render(tab), node => node.type === 'li').map(row => ({
    path: textOf(readVirtualDom(row, node => node.type === 'code')[0]),
    input: readVirtualDom(row, node => node.type === 'input' && node.props.type === 'checkbox')[0],
  }));
  const names = dom => readVirtualDom(dom, node => node.props?.className === 'dgc-repository-name').map(textOf);
  const batch = dom => readVirtualDom(dom, matchButton('Commit all repositories'));
  const refresh = async () => { await t.settle(); t.render(p); await t.settle(); return t.render(p); };
  assert.deepEqual(checkboxes().map(({path, input}) => [path, input.props.checked]), [['area-a/tool', true], ['area-b/tool', true]]);
  assert.deepEqual(names(await refresh()), ['area-a/tool', 'area-b/tool']);

  checkboxes()[0].input.props.onChange({ target: { checked: false } });
  const oneSelected = await refresh();
  assert.deepEqual(names(oneSelected), ['tool']);
  await batch(oneSelected)[0].props.onClick();
  assert.deepEqual(t.calls.filter(call => call.method === 'commit').map(call => call.payload.cwd), [cwd, entries[1].root]);

  t.unmount(tab);
  tab = t.mount('sidebar.right.pane.tab');
  t.render(tab); await t.settle();
  assert.deepEqual(checkboxes().map(({input}) => input.props.checked), [false, true]);
  checkboxes()[1].input.props.onChange({ target: { checked: false } });
  const noneSelected = await refresh();
  assert.deepEqual(names(noneSelected), []);
  assert.equal(batch(noneSelected).length, 0);
  assert.equal(readVirtualDom(noneSelected, matchButton('Stage and commit all changes')).length, 1);

  checkboxes()[0].input.props.onChange({ target: { checked: true } });
  const reselected = await refresh();
  assert.deepEqual(names(reselected), ['tool']);
  assert.equal(batch(reselected).length, 1);
  t.unmount(tab); t.unmount(p);
});

test('ignore subpaths sits before the inventory and saves add, remove and default rules for the workspace', async () => {
  const cwd = '/example/repo-one';
  const rows = ['.agent-work/scratch', 'area/artifacts/hidden', 'area/vendor/source', 'node_modules/dependency', 'artifacts-copy/kept'].map(relativePath =>
    ({ root: cwd + '/' + relativePath, relativePath, name: relativePath.split('/').at(-1) }));
  const delayedScan = Promise.withResolvers();
  let holdNextGroupScan = false;
  let staleGroup;
  const t = clientHarness({ fakeNow: 1000, subrepositories: { [cwd]: rows }, workspaceResponse: (request, value) => {
    if (!request.discover && holdNextGroupScan) {
      holdNextGroupScan = false;
      staleGroup = value;
      return delayedScan.promise;
    }
    return value;
  } });
  const panel = t.mount('shell.overlay'), settings = t.mount('sidebar.right.pane.tab');
  const button = (label) => readVirtualDom(t.render(settings), node => node.type === 'button' &&
    (textOf(node) === label || node.props['aria-label'] === label))[0];
  const input = () => readVirtualDom(t.render(settings), node => node.type === 'input' &&
    node.props['aria-label'] === 'Directory name (e.g. .agent-work)')[0];
  const defaultToggle = `Ignore subpaths (${DEFAULT_IGNORED_SUBREPOSITORY_DIRS.length})`;
  const listed = () => readVirtualDom(t.render(settings), node => node.type === 'li').map(row => textOf(row).trim());
  const shown = () => readVirtualDom(t.render(panel), node => node.props?.className === 'dgc-repository-name').map(textOf);
  const renderAfterSave = async () => { await t.settle(); t.render(settings); await t.settle(); t.render(panel); };
  const ignoreWrites = () => t.calls.filter(call => call.method === 'saveSettings' && 'ignoredSubrepositoryDirs' in call.payload.patch);
  try {
    t.render(panel); await t.settle(); t.render(panel);
    t.render(settings); await t.settle(); t.render(settings); await t.settle();
    const overview = textOf(t.render(settings));
    assert.ok(overview.indexOf('Include subrepositories') < overview.indexOf(defaultToggle));
    assert.ok(overview.indexOf(defaultToggle) < overview.indexOf('area/artifacts/hidden'));
    assert.deepEqual(listed(), ['area/artifacts/hidden', 'artifacts-copy/kept']);
    t.advanceTime(900); t.fireIntervals(900); await t.settle();
    const mainReads = () => t.calls.filter(call => call.method === 'status' && call.payload.cwd === cwd).length;
    const beforeRulesChanged = mainReads();
    holdNextGroupScan = true;
    t.fireIntervals(30000); await t.settle();
    assert.ok(staleGroup?.children.some(child => child.name === 'hidden'));
    assert.equal(button(defaultToggle).props['aria-expanded'], false);
    button(defaultToggle).props.onClick();
    assert.equal(button(defaultToggle).props['aria-expanded'], true);
    input().props.onChange({ target: { value: 'area/artifacts' } });
    assert.equal(input().props['aria-invalid'], true);
    assert.equal(button('Add').props.disabled, true);
    input().props.onChange({ target: { value: ' .agent-work ' } });
    assert.equal(button('Add').props.disabled, true, 'trimmed duplicates cannot be added');
    input().props.onChange({ target: { value: ' artifacts ' } });
    input().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true } });
    assert.equal(ignoreWrites().length, 0, 'Enter confirms the IME composition, not the setting');
    input().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault() {} });
    await renderAfterSave();
    assert.deepEqual(ignoreWrites().map(call => JSON.parse(JSON.stringify(call.payload))), [
      { cwd, patch: { ignoredSubrepositoryDirs: [...DEFAULT_IGNORED_SUBREPOSITORY_DIRS, 'artifacts'] } },
    ]);
    assert.deepEqual(listed(), ['artifacts-copy/kept']);
    assert.deepEqual(shown(), ['kept']);
    const groupReads = () => t.calls.filter(call => call.method === 'workspaceRepositories' && !call.payload.discover).length;
    const beforeLateReply = groupReads();
    delayedScan.resolve(staleGroup);
    await t.settle();
    assert.equal(groupReads(), beforeLateReply + 1, 'the stale scan cannot satisfy a new ruleset');
    assert.deepEqual(shown(), ['kept']);
    t.advanceTime(900); t.fireIntervals(900); await t.settle();
    assert.equal(mainReads(), beforeRulesChanged + 1, 'rule changes invalidate status even with a fixed Git token');
    await readVirtualDom(t.render(panel), matchButton('Commit all repositories'))[0].props.onClick();
    assert.deepEqual(t.calls.filter(call => call.method === 'commit').map(call => call.payload.cwd), [cwd, cwd + '/artifacts-copy/kept']);

    button('Remove artifacts').props.onClick(); await renderAfterSave();
    assert.deepEqual(listed(), ['area/artifacts/hidden', 'artifacts-copy/kept']);
    assert.deepEqual(shown(), ['hidden', 'kept']);
    button('Remove .agent-work').props.onClick(); await renderAfterSave();
    assert.deepEqual(listed(), ['.agent-work/scratch', 'area/artifacts/hidden', 'artifacts-copy/kept']);
    button('Remove node_modules').props.onClick(); await renderAfterSave();
    assert.deepEqual(listed(), ['.agent-work/scratch', 'area/artifacts/hidden', 'node_modules/dependency', 'artifacts-copy/kept']);
    button('Remove vendor').props.onClick(); await renderAfterSave();
    assert.deepEqual(listed(), ['.agent-work/scratch', 'area/artifacts/hidden', 'area/vendor/source', 'node_modules/dependency', 'artifacts-copy/kept']);
    assert.ok(button('Ignore subpaths (' + (DEFAULT_IGNORED_SUBREPOSITORY_DIRS.length - 3) + ')').props['aria-expanded']);
    button('Restore defaults').props.onClick(); await renderAfterSave();
    assert.equal(ignoreWrites().at(-1).payload.patch.ignoredSubrepositoryDirs, null);
    assert.ok(button(defaultToggle));
    assert.deepEqual(listed(), ['area/artifacts/hidden', 'artifacts-copy/kept']);
    assert.deepEqual(shown(), ['hidden', 'kept']);
  } finally { delayedScan.resolve(staleGroup); t.unmount(settings); t.unmount(panel); }
});

test('a subrepository refused by Git\'s ownership check shows a short localized hint in the panel and settings', async () => {
  const t = clientHarness({ workspaceResponse: (_request, value) => ({
    ...value,
    scanError: 'models/medleyvox/code: Git refused the directory (dubious ownership; see safe.directory)',
    scanErrorKind: 'unsafe_directory', scanErrorPath: 'models/medleyvox/code',
  }) });
  const panel = t.mount('shell.overlay'), settings = t.mount('sidebar.right.pane.tab');
  const alerts = dom => readVirtualDom(dom, node => node.props?.role === 'alert').map(textOf);
  try {
    t.render(panel); await t.settle(); t.render(panel);
    t.render(settings); await t.settle(); t.render(settings); await t.settle();
    const english = 'Subrepository models/medleyvox/code is owned by a different account, so Git refused it (add it to safe.directory)';
    assert.deepEqual(alerts(t.render(panel)), [english]);
    assert.deepEqual(alerts(t.render(settings)), [english]);
    t.locale.setLocale('zh');
    assert.match(textOf(t.render(panel)), /子仓库 models\/medleyvox\/code 的目录所有者与当前用户不同，Git 拒绝访问/);
    assert.match(textOf(t.render(settings)), /子仓库 models\/medleyvox\/code 的目录所有者与当前用户不同，Git 拒绝访问/);
    assert.doesNotMatch(textOf(t.render(panel)) + textOf(t.render(settings)), /Could not complete the subrepository scan|未能完整扫描|Command failed/);
  } finally { t.unmount(settings); t.unmount(panel); }
});

test('regular commit stays enabled when the previous Host reports line changes without hasChanges', async () => {
  const t = clientHarness({ legacyStatus: true, statusResponse: (_request, status) => ({ ...status, additions: 154, deletions: 93 }) });
  const panel = t.mount('shell.overlay');
  try {
    t.render(panel); await t.settle(); t.render(panel); await t.settle();
    const dom = t.render(panel);
    assert.match(textOf(dom), /main.*\+154.*−93/);
    const button = readVirtualDom(dom, matchButton('Stage and commit all changes'))[0];
    assert.equal(button.props.disabled, false, 'positive status must enable Commit even without hasChanges');
    await button.props.onClick();
    const commits = t.calls.filter(call => call.method === 'commit');
    assert.equal(commits.length, 1);
    assert.equal(commits[0].payload.cwd, '/example/repo-one');
    assert.equal(commits[0].payload.batch, undefined);
  } finally { t.unmount(panel); }
});

test('batch commit skips clean previous Host statuses but includes zero-line staged changes', async () => {
  const cwd = '/example/repo-one';
  const staged = { root: cwd + '/staged', name: 'staged', relativePath: 'staged' };
  const t = clientHarness({ legacyStatus: true, subrepositories: { [cwd]: [staged] },
    statusResponse: ({ cwd: root }, status) => ({ ...status, additions: 0, deletions: 0, stagedFiles: root === staged.root ? 1 : 0 }),
  });
  const panel = t.mount('shell.overlay');
  try {
    t.render(panel); await t.settle(); t.render(panel); await t.settle();
    await readVirtualDom(t.render(panel), matchButton('Commit all repositories'))[0].props.onClick();
    assert.deepEqual(t.calls.filter(call => call.method === 'commit').map(call => call.payload.cwd), [staged.root]);
    assert.doesNotMatch(textOf(t.render(panel)), /Nothing to commit/);
  } finally { t.unmount(panel); }
});

test('the batch button is hidden unless subrepositories are enabled and found', async (t) => {
  const cwd = '/example/repo-one';
  const child = { root: cwd + '/child', relativePath: 'child', name: 'child' };
  const cases = [
    { name: 'disabled with a subrepository present', enabled: false, entries: [child] },
    { name: 'enabled with no subrepositories', enabled: true, entries: [] },
  ];
  for (const { name, enabled, entries } of cases) {
    await t.test(name, async () => {
      const h = clientHarness({ subrepositories: { [cwd]: entries }, includeSubrepositories: { [cwd]: enabled } });
      const p = h.mount('shell.overlay');
      h.render(p); await h.settle();
      const dom = h.render(p);
      assert.equal(readVirtualDom(dom, matchButton('Commit all repositories')).length, 0);
      assert.equal(readVirtualDom(dom, matchButton('Stage and commit all changes')).length, 1);
      h.unmount(p);
    });
  }
});

test('commit all checks current status before dispatch and starts dirty roots independently', async () => {
  const cwd = '/example/repo-one';
  const entries = ['freshly-edited', 'clean', 'slow-status'].map(name => ({ root: cwd + '/' + name, name, relativePath: name }));
  const [edited, clean, slow] = entries.map(entry => entry.root);
  const slowStatus = Promise.withResolvers();
  const cleanStatus = { additions: 0, deletions: 0, hasChanges: false };
  let batchRead = false;
  const t = clientHarness({ subrepositories: { [cwd]: entries },
    statusResponse: ({ cwd: root, workspaceCwd }, previous) => {
      if (!batchRead || !workspaceCwd) return { ...previous, ...cleanStatus };
      if (root === slow) return slowStatus.promise.then(() => ({ ...previous, ...cleanStatus }));
      // The last poll saw a clean repo. The click now sees a zero-line file-mode change.
      return { ...previous, ...cleanStatus, hasChanges: root === edited };
    },
  });
  const panel = t.mount('shell.overlay');
  t.render(panel); await t.settle(); t.render(panel); await t.settle();
  const roots = () => t.calls.filter(call => call.method === 'commit').map(call => call.payload.cwd);
  batchRead = true;
  const done = readVirtualDom(t.render(panel), matchButton('Commit all repositories'))[0].props.onClick();
  try {
    await t.settle();
    assert.deepEqual(roots(), [edited], 'clean main and child never invoke commit; slow status does not block a sibling');
    assert.ok(t.calls.some(call => call.method === 'status' && call.payload.cwd === clean && call.payload.workspaceCwd === cwd));
  } finally {
    slowStatus.resolve(); await done; t.unmount(panel);
  }
  assert.deepEqual(roots(), [edited]);
});

test('pending batch preflight never commits into a previous session', async () => {
  const cwd = '/example/repo-one';
  const child = { root: cwd + '/child', name: 'child', relativePath: 'child' };
  const pending = Promise.withResolvers();
  let preflight = false;
  const t = clientHarness({ subrepositories: { [cwd]: [child] },
    statusResponse: ({ workspaceCwd }, value) => preflight && workspaceCwd === cwd
      ? pending.promise.then(() => value) : value,
  });
  const panel = t.mount('shell.overlay');
  t.render(panel); await t.settle(); t.render(panel); await t.settle();
  preflight = true;
  const done = readVirtualDom(t.render(panel), matchButton('Commit all repositories'))[0].props.onClick();
  try {
    t.selected.value = 'two';
    t.render(panel); await t.settle();
    pending.resolve(); await done;
    assert.ok(!t.calls.some(call => call.method === 'commit'));
  } finally { pending.resolve(); await done; t.unmount(panel); }
});

test('commit all reports independent outcomes and silently handles a repository cleaned after preflight', async () => {
  const cwd='/example/repo-one';
  const entries=['child-a','child-b'].map(name=>({root:cwd+'/'+name,name,relativePath:name}));
  const responses=new Map([cwd,...entries.map(x=>x.root)].map(root=>[root,Promise.withResolvers()]));
  const t=clientHarness({subrepositories:{[cwd]:entries}, includeSubrepositories:{[cwd]:true},commitResult:({cwd})=>responses.get(cwd).promise});
  const p=t.mount('shell.overlay');
  t.render(p);await t.settle();t.render(p);await t.settle();t.render(p);
  const dom=t.render(p);
  const batch=readVirtualDom(dom,matchButton('Commit all repositories'))[0];
  const done=batch.props.onClick();
  await t.settle();
  const commits=t.calls.filter(x=>x.method==='commit');
  assert.deepEqual(commits.map(x=>x.payload.cwd),[cwd,...entries.map(x=>x.root)]);
  assert.ok(commits.every(x=>x.payload.batch===true&&x.payload.workspaceCwd===cwd&&x.payload.sessionId==='one'));
  responses.get(entries[0].root).resolve({success:true,status:'success',hash:'a1b2c3d',message:'test: finished first',additions:1,deletions:0});
  await t.settle();
  const first=t.render(p);
  const child=readVirtualDom(first,n=>n.type==='section'&&n.props['aria-label']==='child-a')[0];
  assert.match(textOf(child), /finished first/);
  assert.equal(readVirtualDom(first,matchButton('Commit all repositories'))[0].props.disabled,true);
  responses.get(cwd).resolve({success:false,status:'skipped'});
  responses.get(entries[1].root).resolve({success:false,status:'failure',error:'hook rejected'});
  await done;
  const complete=t.render(p);
  assert.doesNotMatch(textOf(complete),/Nothing to commit/);
  const failed=readVirtualDom(complete,n=>n.type==='section'&&n.props['aria-label']==='child-b')[0];
  assert.match(textOf(failed), /hook rejected/);
  assert.ok(!t.calls.some(x=>['push','mergeAndDelete'].includes(x.method)));
  t.unmount(p);
});

test('global and explicit repository settings edit one concurrency value per selected model', async ()=>{
  const t=clientHarness({initialGlobalModel:{provider:'mock',model:'m'}});
  const p=t.mount('shell.overlay');t.render(p);await t.settle();
  const tab=t.mount('sidebar.right.pane.tab');t.render(tab);await t.settle();
  const field=dom=>readVirtualDom(dom,n=>n.type==='input'&&n.props['aria-label']==='Concurrency')[0];
  assert.equal(field(t.render(tab)),undefined,'inheriting repositories have no independent field');
  const global=switchTab(t.render,tab,'Global');
  assert.equal(field(global).props.value,'4');
  field(global).props.onChange({target:{value:'2'}});
  field(t.render(tab)).props.onBlur();
  await t.settle();
  const repository=switchTab(t.render,tab,'Repository');
  namedSelect(repository,'Repository model').props.onChange({target:{value:'mock\tm'}});
  await t.settle();
  assert.equal(field(t.render(tab)).props.value,'2');
  field(t.render(tab)).props.onChange({target:{value:'3'}});
  field(t.render(tab)).props.onBlur();
  await t.settle();
  assert.equal(field(switchTab(t.render,tab,'Global')).props.value,'3');
  assert.deepEqual(JSON.parse(JSON.stringify(t.saved.modelConcurrency)),{'["mock","m"]':3});
  t.unmount(tab);t.unmount(p);
});

test('only the global settings show Retry count immediately below Concurrency', async () => {
  const t=clientHarness({initialRepositoryModel:{provider:'mock',model:'m'}});
  const pill=t.mount('shell.overlay'); t.render(pill); await t.settle();
  const tab=t.mount('sidebar.right.pane.tab'); t.render(tab); await t.settle();
  const findRetry=dom=>readVirtualDom(dom,n=>n.type==='input'&&n.props['aria-label']==='Retry count')[0];
  assert.equal(findRetry(t.render(tab)),undefined);
  const global=switchTab(t.render,tab,'Global');
  const numbers=readVirtualDom(global,n=>n.type==='input'&&n.props.type==='number');
  assert.deepEqual(numbers.map(n=>n.props['aria-label']),['Concurrency','Retry count']);
  assert.equal(findRetry(global).props.value,'1');
  findRetry(global).props.onChange({target:{value:''}});
  assert.equal(findRetry(t.render(tab)).props['aria-invalid'],true);
  findRetry(t.render(tab)).props.onBlur(); await t.settle();
  assert.equal(t.saved.retryCount,undefined,'an empty draft is not zero');
  findRetry(t.render(tab)).props.onChange({target:{value:'0'}});
  findRetry(t.render(tab)).props.onBlur(); await t.settle();
  assert.equal(t.saved.retryCount,0);
  assert.equal(findRetry(t.render(tab)).props.value,'0');
  t.unmount(tab);t.unmount(pill);
});
