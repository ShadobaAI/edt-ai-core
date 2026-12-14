import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fixture } from "./helpers.mjs";
import * as wire from "./test-vanessa-ui-fixtures.mjs";
import { inspectSession, requiredTools, runtimeContract, setupSession, connectSession } from "../vanessa/readiness.mjs";
import { parseClientIdentity, parseClientLaunch, parseProcesses, parseProfiles, platformTokens } from "../vanessa/runtime-contract.mjs";
import { runFeature } from "../vanessa/run.mjs";

const trustedManager = { verifyManager: () => true };
function runtime(t, { fileBase = false, extensions = wire.extensions } = {}) {
  const f = fixture(t), basePath = path.join(f.root, "database"), alias = path.join(f.root, "database-alias");
  fs.mkdirSync(basePath);
  fs.symlinkSync(basePath, alias, process.platform === "win32" ? "junction" : "dir");
  const manager = { type: "server", server: "localhost", database: "ui-demo" };
  const base = fileBase ? { type: "file", path: basePath } : manager;
  const profile = { identity: "fixture", stateDir: f.state, projectRoot: f.root, features: f.root, results: f.state,
    mcp: { url: "http://localhost:9876/mcp" }, manager: { infobase: manager },
    client: { name: "TestClient", infobase: base, computerName: "localhost" } };
  const tools = [...requiredTools, "load_features", "select_scenario", "run_scenario"].map(name => ({ name, inputSchema: { type: "object" } }));
  const rewrite = (response, change) => wire.response(change(response.content[0].text));
  const profileText = wire.profiles.content[0].text.replaceAll("ExistingClient", "TestClient")
    .replace('/N"FixtureUser"', '/iTaxi /N"FixtureUser"').replace("| PID | 0 |", "| PID | 19968 |")
    .replace("❌ не подключен", "✅ подключен");
  let selectedProfile = fileBase ? profileText.replace('Srvr="localhost";Ref="ui-demo";', `File="${basePath}";`) : profileText;
  const otherProfile = selectedProfile.replaceAll("TestClient", "OtherClient").replaceAll("FixtureUser", "OtherUser").replace("| PID | 19968 |", "| PID | 20001 |");
  let processes = wire.clientProcess.content[0].text.replace("Найдено по отбору: 1 из 2. Показано: 1.", "Найдено: 2. Показано: 2.").replace("Отбор: 19968.\n", "");
  if (fileBase) processes = processes.replace('/S"localhost\\ui-demo"', `/F"${basePath}"`);
  const baseArgument = fileBase ? `/F"${alias}"` : '/S"localhost\\other-demo"';
  const second = `\n| 20001 | 15.10.2026 22:30:00 | "C:\\App\\1cv8c.exe" ENTERPRISE ${baseArgument} /TESTCLIENT -TPort 48001 /iTaxi /N"OtherUser" |`;
  processes += second;
  let switched = false, stateOverride = null, editorScenario = "Example", onProcess = () => {}, onEditorContent = () => {};
  let created = "win32-filetime:123456", binding = { managerPid: 99999, managerCreated: "win32-filetime:123400" };
  const contract = { ...runtimeContract, processIdentity: pid => created && ({ pid, executable: "C:\\Fixture\\1cv8c.exe", created }), processBinding: () => binding };
  const calls = [], requests = [];
  const client = { request: async (_method, args) => {
    calls.push(args.name);
    requests.push(args);
    if (args.name === "get_process_list_os") { onProcess(); return wire.response(processes); }
    if (args.name === "manage_test_client_profiles") return wire.response(switched ? otherProfile : selectedProfile);
    if (args.name === "get_vanessa_automation_state") return stateOverride || (switched ? rewrite(wire.connectedState, text => text.replaceAll("TestClient", "OtherClient")) : wire.connectedState);
    if (args.name === "get_environment_data") return wire.environment;
    if (args.name === "get_extension_list") return extensions;
    if (args.name === "get_editor_state") {
      if (!args.arguments.includeContent) return wire.editor;
      onEditorContent();
      return wire.response(`# Состояние редактора\n\n## Открытые вкладки\nКоличество: 1\n\n- **→** ${feature}\n\n## Активный документ\n\n### Выбранный сценарий: ${editorScenario}\n\n### Все сценарии из файла:\n- ${editorScenario}\n\n### Содержимое\n\`\`\`gherkin\n${content}\n\`\`\`\n\n## Ошибки в редакторе\nКоличество: 0`);
    }
    if (args.name === "check_syntax") return wire.response(`# Проверка синтаксиса Gherkin\n\n- Файл: ${feature}\n- Синтаксис корректен: да\n- Количество проблем: 0`);
    if (args.name === "select_scenario") return wire.response("Сценарий сделан текущим. Теперь при выполнении текущего сценария будет выполнен этот сценарий.");
    return wire.response("ok");
  } };
  const feature = path.join(f.root, "example.feature"), content = "Feature: Example\nScenario: Example\n  Given example\n";
  fs.writeFileSync(feature, content);
  return { profile, tools, client, calls, requests, contract, feature, alias, second,
    changeProcesses: fn => { processes = fn(processes); }, changeProfile: fn => { selectedProfile = fn(selectedProfile); }, switchClient: () => { switched = true; },
    onProcess: fn => { onProcess = fn; }, onEditorContent: fn => { onEditorContent = fn; },
    setScenario: value => { editorScenario = value; }, setState: value => { stateOverride = value; },
    changeIdentity: value => { created = value; }, changeBinding: value => { binding = value; } };
}

test("blank versions on other extensions do not block VAExtension readiness", async t => {
  const text = wire.extensions.content[0].text
    .replaceAll("| Версия | 9.9.9.9 |", "| Версия |  |")
    .replace("| Версия | 1.41 |", "| Версия | 1.43 |");
  const f = runtime(t, { extensions: wire.response(text) });
  const result = await inspectSession(f.profile, f.client, f.tools, f.contract);
  assert.equal(result.status, "ready", result.reason);
  assert.equal(result.vaExtensionVersion, "1.43");
});

test("an active VAExtension without version information is ready with an unknown version", async t => {
  const text = wire.extensions.content[0].text;
  for (const list of [text.replace("| Версия | 1.41 |", "| Версия |  |"), text.replace(/^\| Версия \| .*\n/gm, "")]) {
    const f = runtime(t, { extensions: wire.response(list) });
    const result = await inspectSession(f.profile, f.client, f.tools, f.contract);
    assert.equal(result.status, "ready", result.reason);
    assert.equal(result.vaExtensionVersion, null);
  }
});

test("readiness still requires exactly one active VAExtension", async t => {
  const text = wire.extensions.content[0].text;
  for (const [name, list] of [
    ["inactive", text.replaceAll("| Активно | да |", "| Активно | нет |")],
    ["missing", text.replaceAll("VAExtension", "OtherExtension")],
    ["duplicate", text.replaceAll("ApplicationExtension", "VAExtension")],
  ]) {
    const f = runtime(t, { extensions: wire.response(list) });
    const result = await inspectSession(f.profile, f.client, f.tools, f.contract);
    assert.equal(result.reason, "active_vaextension_not_verified", name);
  }
});

test("invalid extension activity or repeated fields leave the list unverified", async t => {
  const text = wire.extensions.content[0].text;
  for (const list of [text.replace("| Активно | да |", "| Активно | ? |"), text.replace("| Версия | 1.41 |", "| Версия |  |\n| Версия | 1.41 |")]) {
    const f = runtime(t, { extensions: wire.response(list) });
    const result = await inspectSession(f.profile, f.client, f.tools, f.contract);
    assert.equal(result.reason, "extensions_response_contract_unverified");
  }
});

test("TCP binding distinguishes clients even when launch users or bases are ambiguous", async t => {
  const f = runtime(t);
  f.changeProcesses(text => text.replace('/S"localhost\\other-demo"', '/S"localhost\\ui-demo"').replace(' /N"OtherUser" |', " |"));
  assert.equal((await inspectSession(f.profile, f.client, f.tools, f.contract)).status, "ready");
  const alias = runtime(t, { fileBase: true });
  alias.changeProcesses(text => text.replace(' /N"OtherUser" |', ' /N"FixtureUser" |'));
  assert.equal((await inspectSession(alias.profile, alias.client, alias.tools, alias.contract)).status, "ready");
});

test("different /N values or server aliases do not prove a different authenticated client", async t => {
  const f = runtime(t);
  f.changeProcesses(text => text.replace('/S"localhost\\other-demo"', '/S"127.0.0.1\\ui-demo"'));
  assert.equal((await inspectSession(f.profile, f.client, f.tools, f.contract)).status, "ready");
});

test("an unrelated client need not use the selected client's launch options", async t => {
  const f = runtime(t);
  f.changeProcesses(text => text.replace(" -TPort 48001 /iTaxi", " /iTDI"));
  assert.equal((await inspectSession(f.profile, f.client, f.tools, f.contract)).status, "ready");
  assert.deepEqual(parseClientIdentity('"C:\\App\\1cv8c.exe" ENTERPRISE /S"localhost\\other" /TESTCLIENT /iTDI /N"Other"'), {infobase:{type:"server",server:"localhost",database:"other"}});
  assert.equal(parseClientLaunch('"C:\\App\\1cv8c.exe" ENTERPRISE /S"localhost\\other" /TESTCLIENT /iTaxi /N"Other"').testPort, 1538);
  assert.equal(parseClientLaunch('"C:\\App\\1cv8c.exe" ENTERPRISE /S"localhost\\other" /TESTCLIENT -TPort48001 /iTaxi /N"Other"').testPort, 48001);
  assert.equal(parseClientLaunch('"C:\\App\\1cv8c.exe" ENTERPRISE /S"localhost\\other" /TESTCLIENT -TPortbad /iTaxi /N"Other"'), null);
  assert.equal(parseClientIdentity('"C:\\App\\1cv8c.exe" ENTERPRISE /S"localhost\\other" /TESTCLIENT /N -TPort 48001 /iTaxi'), null);
});

test("a client switch during process discovery prevents readiness", async t => {
  const f = runtime(t); f.onProcess(f.switchClient);
  assert.equal((await inspectSession(f.profile, f.client, f.tools, f.contract)).reason, "session_changed_during_readiness");
});

test("a client switch during the editor handoff blocks the first mutation", async t => {
  const f = runtime(t);
  const result = await runFeature(f.profile, f.client, f.tools, { feature: f.feature, scenario: "Example", beforeOpen: f.switchClient }, f.contract);
  assert.equal(result.reason, "client_binding_changed_or_unverified");
  assert.equal(f.calls.includes("open_feature_file"), false);
});

test("a reused PID within the same displayed second blocks the first mutation", async t => {
  const f = runtime(t);
  const result = await runFeature(f.profile, f.client, f.tools, { feature: f.feature, scenario: "Example",
    beforeOpen: () => f.changeIdentity("win32-filetime:123457") }, f.contract);
  assert.equal(result.reason, "client_binding_changed_or_unverified");
  assert.equal(f.calls.includes("open_feature_file"), false);
});

for (const [name, state, reason] of [
  ["recording", wire.response(wire.connectedState.content[0].text.replace("Включена запись действий пользователя: нет", "Включена запись действий пользователя: да")), "session_busy_with_scenario_or_recording"],
  ["running", wire.response(wire.connectedState.content[0].text.replace("Выполнение сценариев: нет", "Выполнение сценариев: да")), "session_busy_with_scenario_or_recording"],
  ["editor-only state", wire.response("В редактор был загружен фича файл, но ещё ни разу не запускался."), "session_state_response_contract_unverified"],
]) test(`a ${name} after the editor handoff blocks the first mutation`, async t => {
  const f = runtime(t);
  const result = await runFeature(f.profile, f.client, f.tools, { feature: f.feature, scenario: "Example", beforeOpen: () => f.setState(state) }, f.contract);
  assert.equal(result.reason, reason);
  assert.equal(f.calls.includes("open_feature_file"), false);
});

test("a client switch while opening the editor blocks scenario execution", async t => {
  const f = runtime(t); let checks = 0; f.onProcess(() => { if (++checks === 2) f.switchClient(); });
  const result = await runFeature(f.profile, f.client, f.tools, { feature: f.feature, scenario: "Example" }, f.contract);
  assert.equal(result.reason, "client_binding_changed_or_unverified");
  assert.equal(f.calls.includes("run_scenario"), false);
});

test("a changed editor selection during the binding check blocks scenario execution", async t => {
  const f = runtime(t); let checks = 0;
  f.onProcess(() => { if (++checks === 2) f.setScenario("Other"); });
  const result = await runFeature(f.profile, f.client, f.tools, { feature: f.feature, scenario: "Example" }, f.contract);
  assert.equal(result.reason, "selected_scenario_or_file_unverified");
  assert.equal(f.calls.includes("run_scenario"), false);
});

test("complete process inventory refuses hidden command lines and argument files", async t => {
  const f = runtime(t);
  assert.equal((await inspectSession(f.profile, f.client, f.tools, f.contract)).status, "ready");
  const request = f.requests.find(item => item.name === "get_process_list_os");
  assert.deepEqual(request.arguments, { only_1c: true, limit: 0 });
  f.changeProcesses(text => text.replace(f.second, '\n| 20001 | 15.10.2026 22:30:00 |  |'));
  assert.equal((await inspectSession(f.profile, f.client, f.tools, f.contract)).reason, "unique_actual_test_client_process_not_verified");
  f.changeProcesses(text => text.replace('| 20001 | 15.10.2026 22:30:00 |  |', '| 20001 | 15.10.2026 22:30:00 | "C:\\App\\1cv8c.exe" /@"C:\\args.txt" |'));
  assert.equal((await inspectSession(f.profile, f.client, f.tools, f.contract)).reason, "unique_actual_test_client_process_not_verified");
  f.changeProcesses(text => text.replace('/@"C:\\args.txt"', 'ENTERPRISE /TESTCLIENT /@"C:\\args.txt"'));
  assert.equal((await inspectSession(f.profile, f.client, f.tools, f.contract)).reason, "unique_actual_test_client_process_not_verified");
  const command='"C:\\App\\1cv8c.exe" ENTERPRISE /S"localhost\\ui-demo" /TESTCLIENT /iTaxi';
  for (const suffix of [' /@"C:\\args.txt"', ' /IBName"other"', ' /WS"https://example.invalid"']) {
    assert.equal(parseClientIdentity(command + suffix), null);
    assert.equal(parseClientLaunch(command + suffix), null);
  }
});

test("unfiltered two-column process lists work and filtered or truncated inventories fail closed", async t => {
  const f=runtime(t);
  f.changeProcesses(text => text.replace("| PID | Запущен | Командная строка |", "| PID | Командная строка |")
    .replace("|-----|---------|------------------|", "|-----|------------------|")
    .replace(/\| (19968|20001) \| [^|]* \| /g, "| $1 | "));
  assert.equal((await inspectSession(f.profile, f.client, f.tools, f.contract)).status, "ready");
  f.changeProcesses(text => text.replace("Найдено: 2. Показано: 2.", "Найдено по отбору: 2 из 2. Показано: 2.\nОтбор: /TESTCLIENT."));
  assert.equal((await inspectSession(f.profile, f.client, f.tools, f.contract)).reason, "unique_actual_test_client_process_not_verified");
  const truncated=wire.response(wire.clientProcess.content[0].text.replace("Показано: 1.", "Показано: 0."));
  assert.equal(parseProcesses(truncated), null);
});

test("unrelated process arguments never enter readiness evidence", async t => {
  const f=runtime(t), secret="opaque-private-argument";
  f.changeProcesses(text=>text.replace("Найдено: 2. Показано: 2.", "Найдено: 3. Показано: 3.")+
    `\n| 30001 | 15.10.2026 22:30:00 | "C:\\App\\1cv8.exe" ENTERPRISE /C${secret} |`);
  const result=await inspectSession(f.profile,f.client,f.tools,f.contract);
  assert.equal(result.status,"ready");assert.equal(JSON.stringify(result).includes(secret),false);
});

test("missing or replaced process or TCP proof blocks mutation", async t => {
  for (const change of [f=>f.changeIdentity(null),f=>f.changeBinding(null)]) {
    const f=runtime(t);change(f);
    const result=await runFeature(f.profile,f.client,f.tools,{feature:f.feature,scenario:"Example"},f.contract);
    assert.equal(result.stage,"readiness");assert.equal(f.calls.includes("open_feature_file"),false);
  }
  const f=runtime(t);
  const result=await runFeature(f.profile,f.client,f.tools,{feature:f.feature,scenario:"Example",
    beforeOpen:()=>f.changeBinding({managerPid:99999,managerCreated:"win32-filetime:123401"})},f.contract);
  assert.equal(result.reason,"manager_test_client_connection_unverified");assert.equal(f.calls.includes("open_feature_file"),false);
});

test("Vanessa-owned credentials are never included in readiness evidence", async t => {
  const f=runtime(t), user="private-fixture-user", password="private-fixture-password";
  f.changeProfile(text=>text.replace('/iTaxi /N"FixtureUser"',`/iTaxi /N"${user}" /P"${password}"`)
    .replace('Ref="ui-demo";',`Ref="ui-demo";Usr="${user}";Pwd="${password}";`)
    .replace("| Синоним |  |", "| Синоним |  |\n| Дополнительное секретное поле | opaque-secret-value |"));
  f.changeBinding(null);
  const result=await inspectSession(f.profile,f.client,f.tools,f.contract),output=JSON.stringify(result);
  assert.equal(result.reason,"manager_test_client_connection_unverified");
  assert.equal(output.includes(user),false);assert.equal(output.includes(password),false);assert.equal(output.includes("opaque-secret-value"),false);
  f.changeProfile(text=>text.replace(`Usr="${user}";Pwd="${password}";`,`Usr=${user} secret-name;Pwd=${password} secret-words;`));
  const unquoted=JSON.stringify(await inspectSession(f.profile,f.client,f.tools,f.contract));
  for(const value of [user,password,"secret-name","secret-words"])assert.equal(unquoted.includes(value),false);
});

test("a profile-list tool error never exposes its arbitrary response", async t => {
  const f=runtime(t), sentinel="opaque-private-value";
  const client={request:async(method,args)=>args.name==="manage_test_client_profiles"
    ?{isError:true,content:[{type:"text",text:sentinel}]}:f.client.request(method,args)};
  await assert.rejects(inspectSession(f.profile,client,f.tools,f.contract),error=>{
    assert.equal(error.code,"tool_error");assert.equal(JSON.stringify(error.detail).includes(sentinel),false);return true;
  });
});

test("a connection tool error never exposes its arbitrary response", async t => {
  const f=runtime(t), sentinel="opaque-connect-secret";f.setState(wire.state);
  f.changeProfile(text=>text.replace("✅ подключен","❌ не подключен"));
  const client={request:async(method,args)=>args.name==="manage_test_client"
    ?{isError:true,content:[{type:"text",text:sentinel}]}:f.client.request(method,args)};
  await assert.rejects(connectSession(f.profile,client,f.tools,f.contract),error=>{
    assert.equal(error.code,"tool_error");assert.equal(JSON.stringify(error.detail).includes(sentinel),false);return true;
  });
});

test("changing Vanessa connection credentials during discovery invalidates readiness", async t => {
  const f=runtime(t);
  f.changeProfile(text=>text.replace('Ref="ui-demo";','Ref="ui-demo";Usr="example";Pwd="before";'));
  f.onProcess(()=>f.changeProfile(text=>text.replace('Pwd="before"','Pwd="after"')));
  const result=await inspectSession(f.profile,f.client,f.tools,f.contract);
  assert.equal(result.reason,"session_changed_during_readiness");assert.equal(JSON.stringify(result).includes('before'),false);assert.equal(JSON.stringify(result).includes('after'),false);
});

test("changing a Vanessa profile during the handoff blocks the first mutation", async t => {
  const f=runtime(t);
  f.changeProfile(text=>text.replace('Ref="ui-demo";','Ref="ui-demo";Usr="old-login";Pwd="old-secret";'));
  const result=await runFeature(f.profile,f.client,f.tools,{feature:f.feature,scenario:"Example",
    beforeOpen:()=>f.changeProfile(text=>text.replace('Usr="old-login";Pwd="old-secret";','Usr="new-login";Pwd="new-secret";'))},f.contract);
  assert.equal(result.reason,"client_binding_changed_or_unverified");assert.equal(f.calls.includes("open_feature_file"),false);
  for(const value of ["old-login","old-secret","new-login","new-secret"])assert.equal(JSON.stringify(result).includes(value),false);
});

test("ambiguous Vanessa profile names or synonyms block connection before mutation", async t => {
  for(const [otherName, synonym] of [["OtherClient","tEsTcLiEnT"],["TESTCLIENT",""]]){
    const f=runtime(t);f.setState(wire.state);
    const extra=wire.profiles.content[0].text.replaceAll("ExistingClient",otherName)
      .replace("| Синоним |  |",`| Синоним | ${synonym} |`).split("## Профиль: ")[1];
    f.changeProfile(text=>text.replace("Найдено профилей: 1","Найдено профилей: 2")+"\n## Профиль: "+extra);
    assert.equal((await connectSession(f.profile,f.client,f.tools,f.contract)).reason,"client_profile_mismatch_or_ambiguous");
    assert.equal(f.calls.includes("manage_test_client"),false);
  }
});

test("a conflicting or unknown profile connection status blocks connect", async t => {
  for(const status of ["✅ подключен","❓ неизвестно"]){
    const f=runtime(t);f.setState(wire.state);
    f.changeProfile(text=>text.replace("✅ подключен",status));
    const result=await connectSession(f.profile,f.client,f.tools,f.contract);
    assert.equal(result.reason,"client_connection_state_conflict");assert.equal(f.calls.includes("manage_test_client"),false);
  }
});

test("a profile or connection changed before connect blocks the mutation", async t => {
  for(const change of [
    f=>f.changeProfile(text=>text.replace('Ref="ui-demo";','Ref="other-demo";')),
    f=>f.changeProfile(text=>text.replace('/N"FixtureUser"','/N"DifferentUser"')),
    f=>f.setState(wire.connectedState),
  ]){
    const f=runtime(t);f.setState(wire.state);f.changeProfile(text=>text.replace("✅ подключен","❌ не подключен"));
    const client={request:async(method,args)=>{
      const result=await f.client.request(method,args);
      if(args.name==="get_editor_state" && !args.arguments.includeContent)change(f);
      return result;
    }};
    const result=await connectSession(f.profile,client,f.tools,f.contract);
    assert.equal(result.reason,"client_binding_changed_or_unverified");assert.equal(f.calls.includes("manage_test_client"),false);
  }
});

test("an abbreviated editor state after selection blocks scenario execution", async t => {
  const f=runtime(t);let checks=0;
  f.onProcess(()=>{if(++checks===2)f.setState(wire.response("В редактор был загружен фича файл, но ещё ни разу не запускался."));});
  const result=await runFeature(f.profile,f.client,f.tools,{feature:f.feature,scenario:"Example"},f.contract);
  assert.equal(result.reason,"session_state_response_contract_unverified");assert.equal(f.calls.includes("run_scenario"),false);
});

for (const [mode, name, password, parameters] of [
  ["with credentials", "FixtureUser", "FixturePassword", '/iTaxi /N"FixtureUser" /P"FixturePassword"'],
  ["with just a login", "FixtureUser", "", '/iTaxi /N"FixtureUser"'],
  ["without credentials", "", "", "/iTaxi"],
]) test(`setup creates the selected profile ${mode} before connecting`, async t => {
  const f=runtime(t);let created=false,connected=false;const mutations=[];
  f.profile.client.user = { name, password, interface: "taxi" };
  if (!name) f.changeProcesses(text => text.replace(' /N"FixtureUser"', ''));
  assert.deepEqual(parseProfiles(wire.emptyProfiles),[]);
  assert.equal(parseProfiles(wire.response(wire.emptyProfiles.content[0].text+"\n## Профиль: unexpected")),null);
  assert.equal(parseProfiles(wire.response("# Список профилей клиентов тестирования\n\nПрофили не настроены.")),null);
  const client={request:async(method,args)=>{
    if(args.name==="manage_test_client_profiles"){
      if(args.arguments.action!=="get_list"){mutations.push(args.arguments);created=true;return wire.response("created");}
      if(!created)return wire.emptyProfiles;
      const selected=wire.profiles.content[0].text.replaceAll("ExistingClient","TestClient")
        .replace('/N"FixtureUser"',mutations[0].additional_parameters).replace("| PID | 0 |","| PID | 19968 |")
        .replace("❌ не подключен",connected?"✅ подключен":"❌ не подключен");
      return wire.response(selected);
    }
    if(args.name==="get_vanessa_automation_state")return connected?wire.connectedState:wire.state;
    if(args.name==="manage_test_client"){mutations.push(args.arguments);connected=true;return wire.response("connected");}
    return f.client.request(method,args);
  }};
  const result=await setupSession(f.profile,client,f.tools,f.contract,trustedManager);
  assert.equal(result.status,"ready");assert.equal(result.authenticatedUser,"unverified");
  assert.equal(mutations[0].action,"add"); assert.equal(mutations[0].name,"TestClient");
  assert.equal(mutations[0].infobase_path, 'Srvr="localhost";Ref="ui-demo";');
  assert.equal(mutations[0].additional_parameters, parameters);
  assert.equal(mutations[0].client_type, "Тонкий");
  assert.deepEqual(mutations[1],{action:"connect",profileName:"TestClient"});
  assert.equal(JSON.stringify(result).includes("FixturePassword"),false);
});

test("setup never sends credentials when manager ownership is absent or changes", async t => {
  const f = runtime(t); let calls = 0, checks = 0, writes = 0;
  f.profile.client.user = { name: "FixtureUser", password: "FixturePassword", interface: "taxi" };
  const client = { request: async (method, args) => {
    calls++;
    if (args.name === "get_vanessa_automation_state") return wire.state;
    if (args.name === "manage_test_client_profiles") {
      if (args.arguments.action === "get_list") return wire.emptyProfiles;
      writes++;
    }
    return f.client.request(method, args);
  } };
  assert.equal((await setupSession(f.profile, client, f.tools, f.contract)).reason, "manager_binding_unverified");
  assert.equal(calls, 0);
  const result = await setupSession(f.profile, client, f.tools, f.contract, { verifyManager: () => ++checks === 1 });
  assert.equal(result.reason, "manager_binding_unverified"); assert.equal(writes, 0);
});

test("connect does not launch an existing web client profile", async t => {
  const f = runtime(t); let connections = 0;
  const webProfile = wire.response(wire.profiles.content[0].text.replaceAll("ExistingClient", "TestClient")
    .replace('| Тип клиента | Тонкий |', '| Тип клиента | Web |').replace('/N"FixtureUser"', '/iTaxi /N"FixtureUser"'));
  const client = { request: async (method, args) => {
    if (args.name === "get_vanessa_automation_state") return wire.state;
    if (args.name === "manage_test_client_profiles") return webProfile;
    if (args.name === "manage_test_client") connections++;
    return f.client.request(method, args);
  } };
  const result = await connectSession(f.profile, client, f.tools, f.contract);
  assert.equal(result.reason, "client_type_mismatch_or_unverified"); assert.equal(connections, 0);
});

test("setup refuses a connected client and an ambiguous profile before writing", async t => {
  const f = runtime(t), writes = [];
  f.profile.client.user = { name: "FixtureUser", password: "FixturePassword", interface: "taxi" };
  const connected = await setupSession(f.profile, { request: async (method, args) => {
    if (args.name === "manage_test_client_profiles" && args.arguments.action !== "get_list") writes.push(args);
    return f.client.request(method, args);
  } }, f.tools, f.contract, trustedManager);
  assert.equal(connected.reason, "client_profile_setup_state_unverified");
  assert.deepEqual(writes, []);
  const duplicate = wire.profiles.content[0].text.replaceAll("ExistingClient", "TestClient");
  const duplicateList = wire.response(duplicate.replace("Найдено профилей: 1", "Найдено профилей: 2") + duplicate.slice(duplicate.indexOf("## Профиль:")));
  const disconnected = { request: async (method, args) => {
    if (args.name === "manage_test_client_profiles") {
      if (args.arguments.action !== "get_list") writes.push(args);
      return duplicateList;
    }
    if (args.name === "get_vanessa_automation_state") return wire.state;
    return f.client.request(method, args);
  } };
  const result = await setupSession(f.profile, disconnected, f.tools, f.contract, trustedManager);
  assert.equal(result.reason, "client_profile_setup_state_unverified");
  assert.deepEqual(writes, []);
});

test("setup stops if the selected profile changes between observations", async t => {
  const f = runtime(t); let reads = 0, writes = 0;
  f.profile.client.user = { name: "FixtureUser", password: "FixturePassword", interface: "taxi" };
  const client = { request: async (method, args) => {
    if (args.name === "get_vanessa_automation_state") return wire.state;
    if (args.name === "manage_test_client_profiles") {
      if (args.arguments.action !== "get_list") { writes++; return wire.response("unexpected"); }
      reads++;
      return wire.response(wire.profiles.content[0].text.replaceAll("ExistingClient", "TestClient")
        .replace('/N"FixtureUser"', reads === 1 ? '/iTaxi /N"First"' : '/iTaxi /N"Second"'));
    }
    return f.client.request(method, args);
  } };
  const result = await setupSession(f.profile, client, f.tools, f.contract, trustedManager);
  assert.equal(result.reason, "client_profile_changed_during_setup");
  assert.equal(writes, 0);
  assert.equal(JSON.stringify(result).includes("FixturePassword"), false);
});

test("setup sends the selected application's base and escaped credentials without exposing tool errors", async t => {
  const f = runtime(t), writes = [];
  f.profile.client.infobase = { type: "server", server: "app-server", database: "app-base" };
  f.profile.client.user = { name: 'User"Name', password: 'secret";value', interface: "taxi" };
  const client = { request: async (method, args) => {
    if (args.name === "get_vanessa_automation_state") return wire.state;
    if (args.name === "manage_test_client_profiles") {
      if (args.arguments.action === "get_list") return wire.emptyProfiles;
      writes.push(args.arguments);
      return { isError: true, content: [{ type: "text", text: 'secret";value' }] };
    }
    return f.client.request(method, args);
  } };
  await assert.rejects(setupSession(f.profile, client, f.tools, f.contract, trustedManager), failure =>
    failure.code === "tool_error" && !JSON.stringify(failure.detail).includes('secret";value'));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].infobase_path, 'Srvr="app-server";Ref="app-base";');
  assert.equal(writes[0].additional_parameters, '/iTaxi /N"User""Name" /P"secret"";value"');
  // Vanessa Single converts Srvr/Ref to /S and appends additional parameters
  // to the command line. Credentials must not become part of the base name.
  const baseArg = writes[0].infobase_path.replace("Srvr=", "/S").replace('";Ref="', "\\").replace(/;$/, "");
  const command = `"C:\\App\\1cv8c.exe" ENTERPRISE ${baseArg} /TESTCLIENT -TPort 48001 ${writes[0].additional_parameters}`;
  assert.deepEqual(parseClientLaunch(command), { infobase: f.profile.client.infobase, testPort: 48001, interface: "taxi" });
  assert.ok(platformTokens(command).includes('/NUser"Name'));
  assert.ok(platformTokens(command).includes('/Psecret";value'));
});
