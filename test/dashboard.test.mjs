undefined

test("N26-Übernahme bestätigt erst nach PostgreSQL-Speicherung", () => {
  assert.match(appSource, /async function saveN26Assignments\(\)/);
  assert.match(appSource, /result\.saved !== true/);
  assert.match(appSource, /await saveN26Assignments\(\)/);
  assert.match(appSource, /data = snapshot/);
  assert.match(appSource, /dauerhaft als bezahlte Ausgabe übernommen/);
});
