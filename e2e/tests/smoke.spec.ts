import { expect, type APIRequestContext, test } from '@playwright/test';

const ADMIN = { username: 'admin', password: 'correct-horse-1' };
const csrf = { 'x-pagebin-request': '1' };

test.describe.configure({ mode: 'serial' });

/** Signs the given request context in (sets the session cookie). */
async function login(request: APIRequestContext) {
  const res = await request.post('/api/auth/login', { data: { login: ADMIN.username, password: ADMIN.password }, headers: csrf });
  expect(res.ok()).toBeTruthy();
}

test('first run: setup creates the admin and lands on the feed', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Create admin' }).click();
  await expect(page.getByRole('heading', { name: 'All pages' })).toBeVisible();
  await expect(page.getByText('No pages yet')).toBeVisible();
});

test('publish from the editor, then open the sandboxed page', async ({ page, request }) => {
  await login(page.request);
  await page.goto('/new');
  await page.getByLabel('Title', { exact: true }).fill('E2E Hello');
  await page.getByRole('radio', { name: /^Public/ }).check();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page).toHaveURL(/\/manage\/e2e-hello/);

  const res = await request.get('/e2e-hello/');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-security-policy']).toContain('sandbox allow-scripts');
  expect(await res.text()).toContain('Hello');

  // No trailing slash → redirect so relative assets resolve inside the page.
  const bare = await request.get('/e2e-hello', { maxRedirects: 0 });
  expect(bare.status()).toBe(301);
});

test('private pages: anonymous visitors are sent to sign in; owners load assets through the access key', async ({ request, playwright, baseURL }) => {
  await login(request);
  const created = await request.post('/api/pages', {
    headers: csrf,
    data: {
      slug: 'e2e-private',
      title: 'Private',
      visibility: 'private',
      files: [
        { path: 'index.html', content: '<html><head><title>p</title></head><body><script src="app.js"></script></body></html>' },
        { path: 'app.js', content: 'document.title = "loaded"' },
      ],
    },
  });
  expect(created.ok()).toBeTruthy();

  const anon = await playwright.request.newContext({ baseURL });
  const denied = await anon.get('/e2e-private/', { maxRedirects: 0 });
  expect(denied.status()).toBe(302);
  expect(denied.headers().location).toContain('/login');
  expect((await anon.get('/e2e-private/app.js', { headers: { 'sec-fetch-dest': 'script' } })).status()).toBe(403);

  const html = await (await request.get('/e2e-private/')).text();
  const base = /<base href="([^"]+)"/.exec(html)?.[1];
  expect(base).toMatch(/^\/e2e-private\/~t\//);
  // The key works without any cookie, exactly like a sandboxed page's subresource request.
  expect((await anon.get(`${base}app.js`)).status()).toBe(200);
  await anon.dispose();
});

test('password pages unlock with the right password', async ({ request, playwright, baseURL }) => {
  await login(request);
  const created = await request.post('/api/pages', {
    headers: csrf,
    data: { slug: 'e2e-pw', title: 'PW', visibility: 'password', password: 'open-sesame', markdown: '# Secret notes' },
  });
  expect(created.ok()).toBeTruthy();

  const anon = await playwright.request.newContext({ baseURL });
  expect((await anon.get('/e2e-pw/')).status()).toBe(401);
  const wrong = await anon.post('/e2e-pw/~unlock', { form: { password: 'nope', next: '/e2e-pw/' }, maxRedirects: 0 });
  expect(wrong.status()).toBe(401);
  const right = await anon.post('/e2e-pw/~unlock', { form: { password: 'open-sesame', next: '/e2e-pw/' }, maxRedirects: 0 });
  expect(right.status()).toBe(303);
  const unlocked = await anon.get('/e2e-pw/');
  expect(unlocked.status()).toBe(200);
  expect(await unlocked.text()).toContain('Secret notes');
  await anon.dispose();
});

test('MCP: an API token can create a page', async ({ request }) => {
  await login(request);
  const { token } = await (
    await request.post('/api/tokens', { headers: csrf, data: { name: 'e2e', scopes: ['pages:read', 'pages:write'] } })
  ).json();

  const mcp = (body: object) =>
    request.post('/mcp', {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      data: body,
    });

  const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } } });
  expect(init.ok()).toBeTruthy();

  const call = await mcp({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'create_page', arguments: { slug: 'e2e-mcp', title: 'From MCP', html: '<html><head><title>m</title></head><body>agent</body></html>' } },
  });
  const result = await call.json();
  expect(result.result.isError).toBeFalsy();
  expect(JSON.parse(result.result.content[0].text).url).toContain('/e2e-mcp/');

  // Without a token, MCP points clients at the OAuth metadata.
  const unauth = await request.post('/mcp', { data: {}, headers: { authorization: '' } });
  expect(unauth.status()).toBe(401);
  expect(unauth.headers()['www-authenticate']).toContain('resource_metadata=');
});
