// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fitSvg, prepareSvg } from "@/elements/svgids";

const MARKUP = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" onload="alert(1)">
  <style>#arch { stroke: red } #arch-2 { fill: url(#grad) } .x #tip{}</style>
  <defs>
    <linearGradient id="grad"><stop offset="0"/></linearGradient>
    <marker id="tip"><path d="M0,0"/></marker>
    <clipPath id="clip"><rect width="5" height="5"/></clipPath>
  </defs>
  <script>alert("no")</script>
  <path id="arch" d="M0,0" marker-end="url(#tip)" clip-path="url('#clip')" style="fill: url(&quot;#grad&quot;)" onclick="x()"/>
  <path id="arch-2" d="M0,0" fill="url(#unknown)"/>
  <use href="#arch"/><use xlink:href="#tip"/><a href="#nowhere"><text aria-labelledby="arch tip">t</text></a>
</svg>`;

describe("svg preparation", () => {
  it("prefixes every id and every reference to it", () => {
    const { root, ids, error } = prepareSvg(MARKUP, "sk-fig-");
    expect(error).toBeNull();
    expect([...ids]).toEqual([
      ["grad", "sk-fig-grad"],
      ["tip", "sk-fig-tip"],
      ["clip", "sk-fig-clip"],
      ["arch", "sk-fig-arch"],
      ["arch-2", "sk-fig-arch-2"],
    ]);
    const svg = root!;
    const arch = svg.querySelector("#sk-fig-arch")!;
    expect(arch.getAttribute("marker-end")).toBe("url(#sk-fig-tip)");
    expect(arch.getAttribute("clip-path")).toBe("url('#sk-fig-clip')");
    expect(arch.getAttribute("style")).toContain('url("#sk-fig-grad")');
    expect(svg.querySelector("#sk-fig-arch-2")!.getAttribute("fill")).toBe("url(#unknown)");
    const uses = svg.querySelectorAll("use");
    expect(uses[0].getAttribute("href")).toBe("#sk-fig-arch");
    expect(uses[1].getAttributeNS("http://www.w3.org/1999/xlink", "href")).toBe("#sk-fig-tip");
    expect(svg.querySelector("a")!.getAttribute("href")).toBe("#nowhere");
    expect(svg.querySelector("text")!.getAttribute("aria-labelledby")).toBe("sk-fig-arch sk-fig-tip");
    const css = svg.querySelector("style")!.textContent!;
    const scope = ':where([data-sk-scope="sk-fig-"])';
    expect(css).toContain(`${scope} #sk-fig-arch { stroke: red; }`);
    expect(css).toContain(`${scope} #sk-fig-arch-2 { fill: url("#sk-fig-grad"); }`);
    expect(css).toContain(`${scope} .sk-fig-x #sk-fig-tip {`);
    expect(svg.querySelector("[id='arch'], [id='tip']")).toBeNull();
  });

  it("removes scripts and on* attributes", () => {
    const svg = prepareSvg(MARKUP, "sk-fig-").root!;
    expect(svg.querySelector("script")).toBeNull();
    expect(svg.getAttribute("onload")).toBeNull();
    expect(svg.querySelector("#sk-fig-arch")!.getAttribute("onclick")).toBeNull();
  });

  it("prefixes per element, so two figures never clash", () => {
    // the figure of tests/fixtures/element_connector.json
    const markup =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><defs><marker id="tip" markerWidth="6" markerHeight="6" refX="3" refY="3"><path d="M0,0 L6,3 L0,6 z"/></marker></defs><rect id="support" x="10" y="80" width="180" height="10"/><path id="arch" d="M20,80 Q100,0 180,80" fill="none" stroke="black" marker-end="url(#tip)"/><circle id="hinge" cx="100" cy="40" r="4" style="display:none"/></svg>';
    const a = prepareSvg(markup, "sk-one-").root!;
    const b = prepareSvg(markup, "sk-two-").root!;
    const idsA = [...a.querySelectorAll("[id]")].map((e) => e.id);
    const idsB = [...b.querySelectorAll("[id]")].map((e) => e.id);
    expect(idsA).toEqual(["sk-one-tip", "sk-one-support", "sk-one-arch", "sk-one-hinge"]);
    expect(idsA.some((id) => idsB.includes(id))).toBe(false);
    expect(a.querySelector("#sk-one-arch")!.getAttribute("marker-end")).toBe("url(#sk-one-tip)");
  });

  it("reads markup without xmlns and reports what is not an svg", () => {
    const loose = prepareSvg('<svg viewBox="0 0 1 1"><circle id="c" r="1"/></svg>', "p-");
    expect(loose.root?.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(loose.ids.get("c")).toBe("p-c");
    expect(prepareSvg("<div>no</div>", "p-").root).toBeNull();
  });

  it("fits: contain, cover, fill, and a viewBox from width and height", () => {
    const svg = prepareSvg('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"/>', "p-").root!;
    fitSvg(svg, "cover");
    expect(svg.getAttribute("viewBox")).toBe("0 0 200 100");
    expect(svg.getAttribute("preserveAspectRatio")).toBe("xMidYMid slice");
    expect(svg.getAttribute("width")).toBe("100%");
    fitSvg(svg, "fill");
    expect(svg.getAttribute("preserveAspectRatio")).toBe("none");
    fitSvg(svg, "contain");
    expect(svg.getAttribute("preserveAspectRatio")).toBe("xMidYMid meet");
  });
});

describe("svg sanitizing (reviewer payloads)", () => {
  const clean = (markup: string, prefix = "sk-a-") => prepareSvg(markup, prefix);
  const html = (markup: string) => clean(markup).root!.outerHTML;

  it("removes foreignObject, iframe, object, embed and every script, namespaced ones included", () => {
    const out = clean(
      `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="10" height="10"><iframe xmlns="http://www.w3.org/1999/xhtml" srcdoc="&lt;script&gt;parent.alert(4)&lt;/script&gt;"></iframe></foreignObject>` +
        `<x:script xmlns:x="http://www.w3.org/2000/svg">alert(6)</x:script>` +
        `<h:object xmlns:h="http://www.w3.org/1999/xhtml" data="x.swf"/><h:embed xmlns:h="http://www.w3.org/1999/xhtml" src="x.swf"/>` +
        `<h:img xmlns:h="http://www.w3.org/1999/xhtml" src="http://tracker.example/i.png"/><h:style xmlns:h="http://www.w3.org/1999/xhtml">body{display:none}</h:style>` +
        `<rect id="r" width="1" height="1"/></svg>`,
    );
    const markup = out.root!.outerHTML;
    for (const word of ["foreignObject", "iframe", "srcdoc", "script", "alert", "object", "embed", "img", "tracker", "body"]) expect(markup).not.toContain(word);
    expect(out.root!.querySelector("rect")).not.toBeNull();
    expect(out.removed.length).toBeGreaterThan(0);
    // without xmlns (read as HTML)
    expect(html(`<svg><foreignObject><iframe src="javascript:parent.alert(5)"></iframe></foreignObject><rect/></svg>`)).not.toMatch(/iframe|javascript/i);
  });

  it("keeps only same-document # references and data:image/ URIs in href and xlink:href", () => {
    const out = html(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a href="javascript:alert(1)"><rect id="r" width="10" height="10"/></a>` +
        `<a xlink:href=" JavaScript:alert(2)"><circle r="3"/></a><image href="http://tracker.example/i.png"/><image href="data:image/png;base64,AAAA"/>` +
        `<use href="http://evil.example/s.svg#a"/><use href="#r"/><use href="data:image/svg+xml,x"/><feImage xlink:href="https://x.example/i.png"/></svg>`,
    );
    expect(out).not.toMatch(/javascript|tracker|evil|x\.example|image\/svg\+xml/i);
    expect(out).toContain('href="data:image/png;base64,AAAA"');
    expect(out).toContain('href="#sk-a-r"');
  });

  it("removes set and animate elements that target href or event handlers, and event-handler attributes", () => {
    const out = html(
      `<svg xmlns="http://www.w3.org/2000/svg"><a><set attributeName="href" to="javascript:alert(3)"/><animate attributeName="xlink:href" values="javascript:alert(7)"/>` +
        `<set attributeName="onclick" to="alert(8)"/><animate attributeName="opacity" from="0" to="1" dur="1s"/><text onmouseover="alert(9)">x</text></a></svg>`,
    );
    expect(out).not.toMatch(/alert|javascript|onmouseover/);
    expect(out).toContain('attributeName="opacity"');
  });

  it("loads nothing from the network: @import, external url() in styles and attributes", () => {
    const out = clean(
      `<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(http://evil.example/x.css); @font-face { font-family: F; src: url(http://evil.example/f.woff2) } .st0{fill:url(http://evil.example/p.svg#g)} .st1{fill:url(#g)}</style>` +
        `<linearGradient id="g"/><rect class="st0" style="fill: url(https://evil.example/q.svg#g); stroke: red" filter="url(http://evil.example/f.svg#f)"/><set attributeName="fill" to="url(http://evil.example/z#g)"/></svg>`,
    );
    const markup = out.root!.outerHTML;
    expect(markup).not.toContain("evil");
    expect(markup).toContain("stroke: red");
    expect(out.root!.querySelector("style")!.textContent).toContain('url("#sk-a-g")');
  });

  it("scopes a figure's <style>: its classes and ids are prefixed and its rules match only inside the figure", () => {
    const a = clean(`<svg xmlns="http://www.w3.org/2000/svg"><style>.st0{fill:#ff0000} rect, .sk-title { display: none } #b:hover{}</style><rect class="st0 big" id="b"/></svg>`, "sk-a-");
    const b = clean(`<svg xmlns="http://www.w3.org/2000/svg"><style>.st0{fill:#0000ff}</style><rect class="st0"/></svg>`, "sk-b-");
    const rootA = a.root!;
    expect(rootA.getAttribute("data-sk-scope")).toBe("sk-a-");
    expect(rootA.querySelector("rect")!.getAttribute("class")).toBe("sk-a-st0 sk-a-big");
    expect(b.root!.querySelector("rect")!.getAttribute("class")).toBe("sk-b-st0");
    const css = rootA.querySelector("style")!.textContent!;
    const selectors = css.split("}").map((rule) => rule.split("{")[0].trim()).filter(Boolean);
    // every selector of every rule starts with the figure's scope
    for (const list of selectors) for (const s of list.split(",")) expect(s.trim().startsWith(':where([data-sk-scope="sk-a-"])')).toBe(true);
    expect(css).toContain(".sk-a-st0");
    expect(css).toContain(".sk-a-sk-title");
    expect(css).toContain("#sk-a-b:hover");
    // in a page: figure A's rules do not reach figure B or the page
    document.body.innerHTML = '<div class="sk-title">title</div>';
    const hostA = document.createElement("div");
    const hostB = document.createElement("div");
    hostA.appendChild(document.importNode(rootA, true));
    hostB.appendChild(document.importNode(b.root!, true));
    document.body.append(hostA, hostB);
    // (jsdom applies no SVG <style>: check what each scoped selector matches in the page)
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    const matched = [...sheet.cssRules].flatMap((rule) => [...document.querySelectorAll((rule as CSSStyleRule).selectorText.replace(/:hover/g, ""))]);
    expect(matched.length).toBeGreaterThan(0);
    for (const element of matched) expect(hostA.contains(element)).toBe(true);
    expect(matched).toContain(hostA.querySelector("rect"));
  });
});
