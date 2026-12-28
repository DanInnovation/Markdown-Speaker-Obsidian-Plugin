const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const preferences = {
  engine: "browser", browserVoice: "B", browserLocale: "en-US",
  sayVoice: "S", sayLocale: "en_US", rate: 200,
};

async function setup(autoMarks, manualMarks = {}) {
  class TFile {}
  class TFolder {}
  const notices = [];
  const writes = [];
  let rename;
  const api = {
    TFile, TFolder, ItemView: class {}, Plugin: class {},
    Notice: class { constructor(message) { notices.push(message); } },
  };
  const mod = {};
  runInNewContext(readFileSync(join(__dirname, "main.js"), "utf8"), {
    module: mod, structuredClone, require: (name) => { assert.equal(name, "obsidian"); return api; },
  });
  const plugin = new mod.exports();
  const settings = { ...preferences, autoMarks, manualMarks };
  const on = (name, fn) => { if (name === "rename") rename = fn; };
  plugin.app = { vault: { on }, workspace: { on, getLeavesOfType: () => [] } };
  plugin.loadData = async () => settings;
  plugin.saveData = async (data) => writes.push(structuredClone(data));
  plugin.registerView = plugin.addRibbonIcon = plugin.addCommand = plugin.registerEvent = () => {};
  await plugin.onload();
  assert.equal(typeof rename, "function");
  function move(from, to, folder = false) {
    const file = folder ? new TFolder() : new TFile();
    file.path = to;
    file.extension = to.split(".").pop();
    return rename(file, from);
  }
  return { plugin, move, notices, writes };
}

test("moves both mark types, including 0, and ignores unrelated and repeated events", async () => {
  const { move, writes } = await setup({ "a.md": 0, "other/a.md": 5 }, { "a.md": 2 });
  await move("a.md", "新目录/A.md");
  await move("a.md", "新目录/A.md");
  await move("New.md", "untracked.md");
  assert.deepEqual(writes, [{
    autoMarks: { "新目录/A.md": 0, "other/a.md": 5 },
    manualMarks: { "新目录/A.md": 2 }, ...preferences,
  }]);
});

test("moves nested paths once without matching sibling prefixes", async () => {
  const { move, writes } = await setup({ "A/sub/a.md": 9, "AB/a.md": 7 }, { "A/b.md": 0 });
  await move("A", "Books/A", true);
  await move("A/sub/a.md", "Books/A/sub/a.md");
  assert.deepEqual(writes, [{
    autoMarks: { "Books/A/sub/a.md": 9, "AB/a.md": 7 },
    manualMarks: { "Books/A/b.md": 0 }, ...preferences,
  }]);
});

test("preserves conflicting values and removes only identical duplicates", async () => {
  const { move, writes, notices } = await setup(
    { "a.md": 7, "b.md": 0 }, { "a.md": 2, "b.md": 2 }
  );
  await move("a.md", "b.md");
  assert.deepEqual(writes.at(-1), {
    autoMarks: { "a.md": 7, "b.md": 0 }, manualMarks: { "b.md": 2 }, ...preferences,
  });
  assert.equal(notices.length, 1);
});

test("serializes rapid path changes with simultaneous settings writes", async () => {
  const { plugin, move } = await setup({ "a.md": 4 });
  let disk;
  plugin.saveData = async (data) => {
    const snapshot = structuredClone(data);
    if ("a.md" in snapshot.autoMarks) await new Promise(resolve => setTimeout(resolve, 20));
    disk = snapshot;
  };
  const first = plugin.saveSettings();
  await Promise.resolve();
  const next = move("a.md", "b.md");
  plugin.settings.rate = 215;
  await Promise.all([first, next, move("b.md", "c.md"), plugin.saveSettings()]);
  assert.deepEqual(disk, { autoMarks: { "c.md": 4 }, manualMarks: {}, ...preferences, rate: 215 });
});

test("a failed write alerts the user without blocking the next save", async () => {
  const { plugin, move, notices } = await setup({ "a.md": 3 });
  plugin.saveData = async () => { throw Error("Read-only test volume"); };
  await assert.rejects(move("a.md", "b.md"), /Read-only test volume/);
  assert.equal(notices.length, 1);
  let disk;
  plugin.saveData = async (data) => { disk = structuredClone(data); };
  await move("b.md", "c.md");
  assert.deepEqual(disk.autoMarks, { "c.md": 3 });
});
