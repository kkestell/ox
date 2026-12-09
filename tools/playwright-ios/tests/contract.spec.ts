import { test as base, expect, type Page } from "@playwright/test";
import http from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
const html = await readFile(new URL("./page.html", import.meta.url));
type Site = { url: string; posts: string[] };
type Entry = {
	type: string;
	id: string;
	key?: string;
	trusted: boolean;
	time: number;
};
declare global {
	interface Window {
		token: string;
		first: [string, number];
		elapsed: boolean;
		events: Entry[];
	}
}
const test = base.extend<{ site: Site }>({
	site: async ({}, use) => {
		const posts: string[] = [];
		const server = http
			.createServer(async (req, res) => {
				if (req.url === "/echo") {
					const chunks = [];
					for await (const chunk of req) chunks.push(chunk);
					posts.push(Buffer.concat(chunks).toString());
					res.end(posts.at(-1));
					return;
				}
				res.setHeader("Content-Type", "text/html");
				res.end(html);
			})
			.listen(0, "127.0.0.1");
		await once(server, "listening");
		try {
			await use({
				url: `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/`,
				posts,
			});
		} finally {
			server.close();
		}
	},
});
const records = (page: Page, type: string) =>
	page.evaluate(
		(type) =>
			window.events
				.filter((e) => e.type === type)
				.map((e) => [e.id, e.trusted]),
		type,
	);
const clear = (page: Page) => page.evaluate(() => (window.events.length = 0));
test.afterEach(async ({ page }, info) => {
	if (info.status !== info.expectedStatus && !page.isClosed())
		await info.attach("Safari events", {
			body: JSON.stringify(await page.evaluate(() => window.events), null, 2),
			contentType: "application/json",
		});
});

test("first script, clock, same-document history, reload, screenshot and HTTP routing", async ({
	page,
	site,
}) => {
	await page.addInitScript(() => (window.token = "installed"));
	await page.clock.install({ time: new Date("2001-01-01Z") });
	await page.goto(site.url);
	expect(await page.evaluate(() => window.first)).toEqual(["installed", 2001]);
	await page.clock.fastForward(30000);
	expect(await page.evaluate(() => window.elapsed)).toBe(true);
	await page.goto(site.url + "#next");
	await page.goBack();
	await expect(page).toHaveURL(site.url);
	await page.goForward();
	await expect(page).toHaveURL(site.url + "#next");
	await page.reload();
	expect(await page.evaluate(() => window.first)).toEqual(["installed", 2001]);
	await page.route("**/echo", async (r) => {
		expect(r.request().postData()).toBe("original");
		await r.continue({ postData: "rewritten" });
	});
	expect(
		await page.evaluate(async () =>
			(await fetch("/echo", { method: "POST", body: "original" })).text(),
		),
	).toBe("rewritten");
	expect(site.posts).toEqual(["rewritten"]);
	const png = await page.screenshot();
	expect(png.subarray(1, 4).toString()).toBe("PNG");
	expect(png.readUInt32BE(16)).toBe(1206);
});
test("adjacent and repeated taps are independent trusted activations", async ({
	page,
	site,
}) => {
	await page.goto(site.url);
	for (const id of "ABBABA") {
		await page.getByRole("button", { name: id, exact: true }).tap();
	}
	for (const type of ["touchstart", "touchend", "click"])
		expect(await records(page, type)).toEqual(
			Array.from("ABBABA", (id) => [id, true]),
		);
	expect(await records(page, "dblclick")).toEqual([]);
});
test("a page can consume a tap without generating a click", async ({
	page,
	site,
}) => {
	await page.goto(site.url);
	const button = page.getByRole("button", { name: "A", exact: true });
	await button.evaluate((el) =>
		el.addEventListener("touchend", (e) => e.preventDefault(), {
			passive: false,
			once: true,
		}),
	);
	await button.tap();
	expect(await records(page, "touchend")).toEqual([["A", true]]);
	expect(await records(page, "click")).toEqual([]);
});
test("a physical activation can navigate away from the observed document", async ({
	page,
	site,
}) => {
	await page.goto(site.url);
	await page.getByRole("link", { name: "Continue" }).click();
	await expect(page).toHaveURL(site.url + "next");
});
test("checking adjacent transparent radios changes selection through trusted input", async ({
	page,
	site,
}) => {
	await page.goto(site.url);
	for (const [id, name] of [
		["r2", "Two"],
		["r1", "One"],
		["r2", "Two"],
	]) {
		await clear(page);
		const r = page.getByRole("radio", { name });
		await r.check();
		await expect(r).toBeChecked();
		for (const type of ["touchstart", "touchend", "click", "change", "input"])
			expect(await records(page, type)).toEqual([[id, true]]);
		await r.check();
		expect(await records(page, "click")).toHaveLength(1);
	}
});
test("long press on nonselectable content is a held touch, not contextmenu", async ({
	page,
	site,
}) => {
	await page.goto(site.url);
	await page.getByText("Hold", { exact: true }).click({ button: "right" });
	for (const type of ["touchstart", "touchend"])
		expect(await records(page, type)).toEqual([["hold", true]]);
	for (const type of ["contextmenu", "click"])
		expect(await records(page, type)).toEqual([]);
	expect(
		await page.evaluate(
			() =>
				window.events.find((e) => e.type === "touchend")!.time -
				window.events.find((e) => e.type === "touchstart")!.time,
		),
	).toBeGreaterThan(500);
});
test("keyboard entry completes after repeated text, selection replacement and clearing", async ({
	page,
	site,
}) => {
	await page.goto(site.url);
	const field = page.getByRole("textbox", { name: "Text", exact: true });
	await field.tap();
	await expect
		.poll(() => page.evaluate(() => visualViewport!.height))
		.toBeLessThan(600);
	for (const text of ["/Users/sam/book", "Next item", ""]) {
		await clear(page);
		await field.fill(text);
		expect(await field.inputValue()).toBe(text);
		const inputs = await records(page, "input");
		expect(inputs.length).toBeGreaterThan(0);
		expect(inputs.every(([id, trusted]) => id === "field" && trusted)).toBe(
			true,
		);
	}
	await clear(page);
	await field.pressSequentially("book");
	expect(await field.inputValue()).toBe("book");
	for (const type of ["keydown", "keyup"])
		expect(
			await page.evaluate(
				(t) =>
					window.events
						.filter((e) => e.type === t)
						.map((e) => [e.key, e.id, e.trusted]),
				type,
			),
		).toEqual(Array.from("book", (k) => [k, "field", true]));
	for (const key of [
		"Enter",
		"Escape",
		"Tab",
		"Space",
		"ArrowUp",
		"ArrowDown",
		"ArrowLeft",
		"ArrowRight",
		"Home",
		"End",
	]) {
		await clear(page);
		await field.press(key);
		for (const type of ["keydown", "keyup"])
			expect(await records(page, type)).toEqual([["field", true]]);
		if (key === "Enter")
			expect(await records(page, "submit")).toEqual([["form", true]]);
	}
});
test("scrolled field and adjacent visible button can be tapped with keyboard up", async ({
	page,
	site,
}) => {
	await page.goto(site.url);
	const field = page.getByRole("textbox", { name: "Lower text" });
	await field.scrollIntoViewIfNeeded();
	await field.tap();
	await expect
		.poll(() => page.evaluate(() => visualViewport!.height))
		.toBeLessThan(600);
	await field.fill("visible");
	expect(await field.inputValue()).toBe("visible");
	await clear(page);
	await page.getByRole("button", { name: "Lower" }).tap();
	for (const type of ["touchstart", "touchend", "click"])
		expect(await records(page, type)).toEqual([["lower", true]]);
});
for (const [name, act, message] of [
	[
		"noneditable key",
		(p) => p.getByRole("button", { name: "A", exact: true }).press("ArrowDown"),
		/focused editable text field/,
	],
	[
		"selectOption",
		(p) => p.getByLabel("Options").selectOption("Two"),
		/selectOption unsupported/,
	],
	[
		"date fill",
		(p) => p.getByLabel("Date").fill("2026-01-01"),
		/physical fill requires a text field/,
	],
	[
		"synthetic event",
		(p) =>
			p.getByRole("button", { name: "B", exact: true }).dispatchEvent("click"),
		/synthetic dispatchEvent unsupported/,
	],
	[
		"viewport override",
		(p) => p.setViewportSize({ width: 400, height: 600 }),
		/unsupported/,
	],
	["mouse wheel", (p) => p.mouse.wheel(0, 200), /unsupported/],
	["modified key", (p) => p.keyboard.press("Control+a"), /unmodified/],
] satisfies [string, (p: Page) => Promise<unknown>, RegExp][])
	test(`rejects ${name}`, async ({ page, site }) => {
		await page.goto(site.url);
		await expect(act(page)).rejects.toThrow(message);
		expect(await page.getByLabel("Options").inputValue()).toBe("One");
		expect(await records(page, "input")).toEqual([]);
	});
