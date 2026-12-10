"""A tiny reader of the PDF files Chrome prints, for tests: pages, page boxes, text, images.

Text is read from the content streams through each font's ToUnicode map (Chrome writes every
string as hex glyph codes: one byte for Type3 fonts, two for Type0 fonts); Form XObjects are
followed. Good enough to find a title on a page; not a general PDF parser.
"""

import re
import zlib

from stagekit.export.pdf import read_pdf

_REF = re.compile(rb"(\d+)\s+\d+\s+R")


def _head(body):
    match = re.search(rb">>\s*stream(?:\r\n|\n|\r)", body)
    return body if match is None else body[: match.start() + 2]


def stream(objects, number):
    """The decoded data of stream object ``number``."""
    body = objects[number]
    head = _head(body)
    match = re.search(rb">>\s*stream(?:\r\n|\n|\r)", body)
    length = re.search(rb"/Length\s+(\d+)(\s+\d+\s+R)?", head)
    size = int(length.group(1))
    if length.group(2):
        size = int(objects[size].strip())
    data = body[match.end() : match.end() + size]
    if b"/FlateDecode" in head:
        data = zlib.decompress(data)
    return data


def _entry(head, key):
    """The value text of ``/key`` in a dictionary (a ref, a name, a number or a nested dictionary)."""
    match = re.search(rb"/" + key + rb"\s*", head)
    if match is None:
        return None
    rest = head[match.end() :]
    if rest.startswith(b"<<"):
        depth, i = 0, 0
        while i < len(rest):
            if rest.startswith(b"<<", i):
                depth += 1
                i += 2
            elif rest.startswith(b">>", i):
                depth -= 1
                i += 2
                if depth == 0:
                    return rest[:i]
            else:
                i += 1
    if rest.startswith(b"["):
        return rest[: rest.index(b"]") + 1]
    return re.match(rb"(\d+\s+\d+\s+R|/[^\s/<>\[\]]+|[-\d.]+)", rest).group(1)


def _deref(objects, value):
    match = re.fullmatch(_REF, value.strip()) if value else None
    return _head(objects[int(match.group(1))]) if match else value


def pages(data):
    """``(objects, [page dictionary, ...])`` in order."""
    objects, trailer = read_pdf(data)
    root = _head(objects[trailer["Root"]])
    out = []

    def walk(number):
        head = _head(objects[number])
        if re.search(rb"/Type\s*/Pages\b", head):
            for ref in _REF.finditer(_entry(head, b"Kids")):
                walk(int(ref.group(1)))
        else:
            out.append(head)

    walk(int(_REF.search(_entry(root, b"Pages")).group(1)))
    return objects, out


def page_sizes(data):
    """``[(width, height), ...]`` in pt, from each page's /MediaBox."""
    _, heads = pages(data)
    sizes = []
    for head in heads:
        x0, y0, x1, y1 = (float(v) for v in _entry(head, b"MediaBox")[1:-1].split())
        sizes.append((round(x1 - x0, 4), round(y1 - y0, 4)))
    return sizes


def _cmap(text):
    out = {}
    for block in re.findall(rb"beginbfchar(.*?)endbfchar", text, re.S):
        for src, dst in re.findall(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", block):
            out[int(src, 16)] = bytes.fromhex(dst.decode()).decode("utf-16-be", "replace")
    for block in re.findall(rb"beginbfrange(.*?)endbfrange", text, re.S):
        for lo, hi, dst in re.findall(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]+>|\[[^\]]*\])", block):
            lo, hi = int(lo, 16), int(hi, 16)
            if dst.startswith(b"["):
                for k, item in enumerate(re.findall(rb"<([0-9A-Fa-f]+)>", dst)):
                    out[lo + k] = bytes.fromhex(item.decode()).decode("utf-16-be", "replace")
            else:
                start = int(dst[1:-1], 16)
                for k in range(hi - lo + 1):
                    out[lo + k] = chr(start + k)
    return out


def _fonts(objects, resources):
    fonts = {}
    table = _deref(objects, _entry(resources, b"Font")) if resources else None
    for name, number in re.findall(rb"/([^\s/<>\[\]]+)\s+(\d+)\s+\d+\s+R", table or b""):
        head = _head(objects[int(number)])
        tounicode = _entry(head, b"ToUnicode")
        cmap = _cmap(stream(objects, int(_REF.search(tounicode).group(1)))) if tounicode else {}
        width = 2 if re.search(rb"/Subtype\s*/Type0", head) else 1
        fonts[name] = (cmap, width)
    return fonts


def _text(objects, content, resources, depth=0):
    fonts = _fonts(objects, resources)
    xobjects = _deref(objects, _entry(resources, b"XObject")) if resources else None
    out = []
    font = ({}, 1)
    token = re.compile(rb"/([^\s/<>\[\]()]+)\s+[-\d.]+\s+Tf|<([0-9A-Fa-f\s]*)>|/([^\s/<>\[\]()]+)\s+Do")
    for match in token.finditer(content):
        if match.group(1) is not None:
            font = fonts.get(match.group(1), ({}, 1))
        elif match.group(2) is not None:
            raw = bytes.fromhex(re.sub(rb"\s", b"", match.group(2)).decode())
            cmap, width = font
            for i in range(0, len(raw) - width + 1, width):
                out.append(cmap.get(int.from_bytes(raw[i : i + width], "big"), ""))
        elif xobjects and depth < 8:
            ref = re.search(rb"/" + re.escape(match.group(3)) + rb"\s+(\d+)\s+\d+\s+R", xobjects)
            if ref:
                number = int(ref.group(1))
                head = _head(objects[number])
                if re.search(rb"/Subtype\s*/Form", head):
                    inner = _deref(objects, _entry(head, b"Resources"))
                    out.append(_text(objects, stream(objects, number), inner, depth + 1))
    return "".join(out)


def page_texts(data):
    """The text of each page (glyphs in drawing order, no spaces between separately drawn runs)."""
    objects, heads = pages(data)
    texts = []
    for head in heads:
        contents = _entry(head, b"Contents")
        numbers = [int(m.group(1)) for m in _REF.finditer(contents)]
        content = b"\n".join(stream(objects, n) for n in numbers)
        texts.append(_text(objects, content, _deref(objects, _entry(head, b"Resources"))))
    return texts


def images(data):
    """``[(width, height, decoded bytes), ...]`` of every image XObject of the file."""
    objects, _ = read_pdf(data)
    out = []
    for number, body in objects.items():
        head = _head(body)
        if re.search(rb"/Subtype\s*/Image", head) and b"/FlateDecode" in head:
            width = int(_entry(head, b"Width"))
            height = int(_entry(head, b"Height"))
            out.append((width, height, stream(objects, number)))
    return out
