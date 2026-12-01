import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import {
  FileAuthStore,
  SupabaseRpcAuthStore,
  setAuthStore,
  getAuthStore,
} from "./authStore.js";

process.env.SKIP_SERVER_LISTEN = "true";

async function runTests() {
  console.log("=== VSTY Mission Control Authentication Test Suite ===");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vsty-auth-test-"));
  const testDbFile = path.join(tmpDir, "users_test_db.json");

  const { default: app } = await import("./server.js");
  const originalStore = getAuthStore();
  const fileStore = new FileAuthStore(testDbFile);
  setAuthStore(fileStore);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind test HTTP server");
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Registration with username, password, and optional phone number
    console.log("Test 1: Register user with username, password, and optional phone number...");
    const regWithPhoneRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "pilot_alpha",
        password: "StrongPassword!123",
        phone: "+91 98765 43210",
      }),
    });
    assert.equal(regWithPhoneRes.status, 201, "Expected 201 Created for valid registration");
    const regWithPhoneData = await regWithPhoneRes.json();
    assert.equal(regWithPhoneData.success, true);
    assert.equal(regWithPhoneData.user.username, "pilot_alpha");
    assert.equal(regWithPhoneData.user.phone, "+91 98765 43210");
    assert.equal(regWithPhoneData.user.role, "operator");
    assert.ok(regWithPhoneData.token, "Expected JWT token on registration");
    const setCookieHeader = regWithPhoneRes.headers.get("set-cookie") || "";
    assert.ok(setCookieHeader.includes("HttpOnly"), "Expected HttpOnly token cookie");
    console.log("  PASS");

    // 2. Registration without phone number (optional phone omitted / blank)
    console.log("Test 2: Register user without phone number (optional phone)...");
    const regNoPhoneRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "pilot_bravo",
        password: "BravoSecurePassword99",
        phone: "   ",
      }),
    });
    assert.equal(regNoPhoneRes.status, 201, "Expected 201 Created when phone is omitted/empty");
    const regNoPhoneData = await regNoPhoneRes.json();
    assert.equal(regNoPhoneData.success, true);
    assert.equal(regNoPhoneData.user.username, "pilot_bravo");
    assert.equal(regNoPhoneData.user.phone, null);
    console.log("  PASS");

    // 3. Duplicate username rejection (exact and case-insensitive)
    console.log("Test 3: Reject duplicate usernames (exact and case-insensitive)...");
    const dupExactRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "pilot_alpha",
        password: "AnotherPassword123",
      }),
    });
    assert.equal(dupExactRes.status, 409, "Expected 409 Conflict for exact duplicate username");
    const dupExactData = await dupExactRes.json();
    assert.equal(dupExactData.success, false);
    assert.match(dupExactData.message, /already exists/i);

    const dupCaseRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "PILOT_ALPHA",
        password: "AnotherPassword123",
      }),
    });
    assert.equal(dupCaseRes.status, 409, "Expected 409 Conflict for case-insensitive duplicate username");
    console.log("  PASS");

    // 4. Invalid password & input validation
    console.log("Test 4: Reject invalid passwords, usernames, and malformed phone numbers...");
    const shortPwRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "pilot_charlie",
        password: "123",
      }),
    });
    assert.equal(shortPwRes.status, 400, "Expected 400 Bad Request for short password (< 6 chars)");
    const shortPwData = await shortPwRes.json();
    assert.equal(shortPwData.success, false);
    assert.match(shortPwData.message, /at least 6 characters/i);

    const emptyPwRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "pilot_charlie",
        password: "",
      }),
    });
    assert.equal(emptyPwRes.status, 400, "Expected 400 Bad Request for empty password");

    const badPhoneRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "pilot_charlie",
        password: "ValidPassword123",
        phone: "not-a-phone",
      }),
    });
    assert.equal(badPhoneRes.status, 400, "Expected 400 Bad Request for invalid phone string");
    console.log("  PASS");

    // 5. Login success & failure
    console.log("Test 5: Login success with correct credentials and failure with wrong password / unknown user...");
    const loginOkRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "pilot_alpha",
        password: "StrongPassword!123",
      }),
    });
    assert.equal(loginOkRes.status, 200, "Expected 200 OK for valid login");
    const loginOkData = await loginOkRes.json();
    assert.equal(loginOkData.success, true);
    assert.equal(loginOkData.user.username, "pilot_alpha");
    assert.equal(loginOkData.user.phone, "+91 98765 43210");
    assert.ok(loginOkData.token);

    const loginWrongPwRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "pilot_alpha",
        password: "WrongPassword999",
      }),
    });
    assert.equal(loginWrongPwRes.status, 401, "Expected 401 Unauthorized for wrong password");
    const loginWrongPwData = await loginWrongPwRes.json();
    assert.equal(loginWrongPwData.success, false);
    assert.match(loginWrongPwData.message, /Invalid credentials/i);

    const loginUnknownRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "nonexistent_operator",
        password: "StrongPassword!123",
      }),
    });
    assert.equal(loginUnknownRes.status, 401, "Expected 401 Unauthorized for unknown user");
    console.log("  PASS");

    // 6. Session token verification (/api/auth/me) & logout (/api/auth/logout)
    console.log("Test 6: Verify JWT session via GET /api/auth/me and logout...");
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${loginOkData.token}` },
    });
    assert.equal(meRes.status, 200);
    const meData = await meRes.json();
    assert.equal(meData.success, true);
    assert.equal(meData.user.username, "pilot_alpha");
    assert.equal(meData.user.phone, "+91 98765 43210");

    // Verify Bearer Authorization takes precedence over a stale/invalid cookie on /api/auth/me
    const meBearerOverStaleCookieRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: {
        Authorization: `Bearer ${loginOkData.token}`,
        Cookie: "token=expired-or-invalid-cookie-token",
      },
    });
    assert.equal(
      meBearerOverStaleCookieRes.status,
      200,
      "Expected valid Bearer header to override stale token cookie on /api/auth/me"
    );

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, { method: "POST" });
    assert.equal(logoutRes.status, 200);
    console.log("  PASS");

    // 7. Argon2 hashing & persistence across store re-instantiation
    console.log("Test 7: Verify Argon2id password hashing and persistence across store restart...");
    const rawFile = JSON.parse(fs.readFileSync(testDbFile, "utf8"));
    const storedAlpha = rawFile.find((u: any) => u.username === "pilot_alpha");
    assert.ok(storedAlpha, "Expected pilot_alpha to be persisted on disk");
    assert.ok(
      String(storedAlpha.passwordHash).startsWith("$argon2id$"),
      "Expected passwordHash to be hashed with Argon2id"
    );
    assert.notEqual(storedAlpha.passwordHash, "StrongPassword!123");

    // Re-instantiate store from disk to simulate a fresh server start
    const restartedStore = new FileAuthStore(testDbFile);
    setAuthStore(restartedStore);

    const loginAfterRestartRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "pilot_bravo",
        password: "BravoSecurePassword99",
      }),
    });
    assert.equal(loginAfterRestartRes.status, 200, "Expected persisted account to authenticate after restart");
    const loginAfterRestartData = await loginAfterRestartRes.json();
    assert.equal(loginAfterRestartData.user.username, "pilot_bravo");
    assert.equal(loginAfterRestartData.user.phone, null);
    console.log("  PASS");

    // 8. SupabaseRpcAuthStore unit test (verifying RPC payloads, secret headers, and error mapping)
    console.log("Test 8: Verify SupabaseRpcAuthStore RPC calls and backend secret header handling...");
    const realFetch = globalThis.fetch;
    process.env.MC_BACKEND_SECRET = "test-shared-rpc-secret";
    const rpcCalls: Array<{ url: string; headers: Record<string, string>; body: any }> = [];

    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input);
      const headers = (init?.headers || {}) as Record<string, string>;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      rpcCalls.push({ url, headers, body });

      if (headers["x-mc-backend-secret"] !== "test-shared-rpc-secret") {
        return new Response(
          JSON.stringify({ code: "42501", message: "Unauthorized backend request" }),
          { status: 401, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.endsWith("/rest/v1/rpc/mc_register_user")) {
        if (body.p_username === "existing_user") {
          return new Response(
            JSON.stringify({ code: "23505", message: "Username already exists" }),
            { status: 409, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify([
            {
              id: "uuid-1234",
              username: body.p_username,
              phone: body.p_phone,
              role: "operator",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.endsWith("/rest/v1/rpc/mc_authenticate_user")) {
        if (body.p_username === "rpc_pilot" && body.p_password === "RpcPass123!") {
          return new Response(
            JSON.stringify([
              {
                id: "uuid-1234",
                username: "rpc_pilot",
                phone: "+15550001111",
                role: "operator",
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    try {
      const rpcStore = new SupabaseRpcAuthStore("https://example.supabase.co", "sb_publishable_test");
      const created = await rpcStore.registerUser({
        username: "rpc_pilot",
        password: "RpcPass123!",
        phone: "+15550001111",
      });
      assert.equal(created.username, "rpc_pilot");
      assert.equal(created.phone, "+15550001111");
      assert.equal(rpcCalls[0].body.p_username, "rpc_pilot");
      assert.equal(rpcCalls[0].body.p_phone, "+15550001111");

      await assert.rejects(
        () =>
          rpcStore.registerUser({
            username: "existing_user",
            password: "RpcPass123!",
          }),
        (err: any) => err.status === 409 && /already exists/i.test(err.message)
      );

      const authed = await rpcStore.authenticateUser({
        username: "rpc_pilot",
        password: "RpcPass123!",
      });
      assert.equal(authed.username, "rpc_pilot");

      await assert.rejects(
        () =>
          rpcStore.authenticateUser({
            username: "rpc_pilot",
            password: "WrongPassword",
          }),
        (err: any) => err.status === 401 && /Invalid credentials/i.test(err.message)
      );
      console.log("  PASS");
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.MC_BACKEND_SECRET;
    }

    // 9. Image Analysis (/api/analyze-image) auth enforcement (401 without/guest/bad token, authorized with Bearer JWT)
    console.log("Test 9: Verify /api/analyze-image enforces auth (401 on missing/guest/bad token) and accepts Bearer JWT...");
    const noAuthAnalyzeRes = await fetch(`${baseUrl}/api/analyze-image`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: "" }),
    });
    assert.equal(noAuthAnalyzeRes.status, 401, "Expected 401 without Authorization header");

    const guestAnalyzeRes = await fetch(`${baseUrl}/api/analyze-image`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer guest-123456",
      },
      body: JSON.stringify({ image: "" }),
    });
    assert.equal(guestAnalyzeRes.status, 401, "Expected 401 for guest placeholder token");

    const badJwtAnalyzeRes = await fetch(`${baseUrl}/api/analyze-image`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer invalid.jwt.token",
      },
      body: JSON.stringify({ image: "" }),
    });
    assert.equal(badJwtAnalyzeRes.status, 401, "Expected 401 for invalid JWT token");

    const validJwtAnalyzeRes = await fetch(`${baseUrl}/api/analyze-image`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${loginOkData.token}`,
      },
      body: JSON.stringify({
        image: "https://example.com/test.jpg",
        missionName: "AuditTest",
        inspectionArea: "Water Tank",
      }),
    });
    assert.equal(validJwtAnalyzeRes.status, 400, "Expected valid Bearer JWT to pass auth and reach payload validation (400)");
    const validAnalyzeData = await validJwtAnalyzeRes.json();
    assert.match(validAnalyzeData.message, /base64/i);

    for (const badImg of ["base64,not-a-header", "data:image/jpeg;base64,", "/media/local.jpg"]) {
      const malformedRes = await fetch(`${baseUrl}/api/analyze-image`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${loginOkData.token}`,
        },
        body: JSON.stringify({ image: badImg }),
      });
      assert.equal(malformedRes.status, 400, `Expected 400 for malformed image payload: ${badImg}`);
    }

    const unauthCapRes = await fetch(`${baseUrl}/capture`, { method: "POST" });
    assert.equal(unauthCapRes.status, 401, "Expected 401 for unauthenticated /capture");
    const unauthSnapRes = await fetch(`${baseUrl}/api/esp-snapshot`, { method: "POST" });
    assert.equal(unauthSnapRes.status, 401, "Expected 401 for unauthenticated /api/esp-snapshot");
    console.log("  PASS");

    // 10. Supabase access token exchange (/api/auth/supabase-session)
    console.log("Test 10: Verify /api/auth/supabase-session verifies Supabase user and issues backend JWT...");
    const realFetchSupa = globalThis.fetch;
    const prevSupaUrl = process.env.SUPABASE_URL;
    const prevSupaKey = process.env.SUPABASE_ANON_KEY;
    process.env.SUPABASE_URL = "https://mock-supabase.supabase.co";
    process.env.SUPABASE_ANON_KEY = "sb_anon_test";

    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input);
      if (url === "https://mock-supabase.supabase.co/auth/v1/user") {
        const authHdr = init?.headers?.Authorization || init?.headers?.authorization;
        if (authHdr === "Bearer valid-supa-access-token") {
          return new Response(
            JSON.stringify({ id: "supa-u-1", email: "oauth_pilot@example.com", phone: null }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ message: "Invalid JWT" }), {
          status: 401,
          headers: { "Content-Type": "application/json" }
        });
      }
      return realFetchSupa(input, init);
    }) as typeof fetch;

    try {
      const badExchRes = await fetch(`${baseUrl}/api/auth/supabase-session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken: "bad-supa-token" }),
      });
      assert.equal(badExchRes.status, 401);

      const okExchRes = await fetch(`${baseUrl}/api/auth/supabase-session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken: "valid-supa-access-token" }),
      });
      assert.equal(okExchRes.status, 200);
      const exchData = await okExchRes.json();
      assert.equal(exchData.success, true);
      assert.equal(exchData.user.username, "oauth_pilot@example.com");
      assert.equal(exchData.user.role, "operator");
      assert.ok(exchData.token);

      const exchAnalyzeRes = await fetch(`${baseUrl}/api/analyze-image`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${exchData.token}`,
        },
        body: JSON.stringify({ image: "https://example.com/test.jpg" }),
      });
      assert.equal(exchAnalyzeRes.status, 400, "Expected exchanged Supabase token to pass auth on /api/analyze-image");
      console.log("  PASS");
    } finally {
      globalThis.fetch = realFetchSupa;
      if (prevSupaUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevSupaUrl;
      if (prevSupaKey === undefined) delete process.env.SUPABASE_ANON_KEY;
      else process.env.SUPABASE_ANON_KEY = prevSupaKey;
    }

    console.log("\nALL 10 AUTHENTICATION TESTS PASSED!");
  } finally {
    setAuthStore(originalStore);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error("AUTH TEST SUITE FAILED:", err);
  process.exit(1);
});
