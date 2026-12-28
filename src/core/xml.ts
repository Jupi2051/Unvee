/** A tiny reader for the plain, attribute-light XML that `cm` writes. */
export interface XmlNode {
  name: string;
  text: string;
  children: XmlNode[];
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[body] ?? whole;
  });
}

export function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: "", text: "", children: [] };
  const stack = [root];
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)[^>]*?(\/?)>|([^<]+)/g;
  for (const match of source.matchAll(token)) {
    const [, cdata, closing, name, selfClosing, text] = match;
    const top = stack[stack.length - 1];
    if (cdata !== undefined) {
      top.text += cdata;
    } else if (text !== undefined) {
      top.text += decode(text);
    } else if (name !== undefined) {
      if (closing) {
        if (stack.length === 1 || top.name !== name) {
          throw new Error(`Unexpected </${name}> in the output of cm`);
        }
        stack.pop();
      } else {
        const node: XmlNode = { name, text: "", children: [] };
        top.children.push(node);
        if (!selfClosing) {
          stack.push(node);
        }
      }
    }
  }
  if (stack.length !== 1) {
    throw new Error("The output of cm ended too early");
  }
  return root;
}

export function child(node: XmlNode | undefined, ...names: string[]): XmlNode | undefined {
  let current = node;
  for (const name of names) {
    current = current?.children.find((c) => c.name === name);
  }
  return current;
}

export function childText(node: XmlNode | undefined, ...names: string[]): string {
  return child(node, ...names)?.text ?? "";
}
