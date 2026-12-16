"""Fast, dependency-free checks for Swallow's static Pages payload."""

from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
import xml.etree.ElementTree as ET

root = Path(__file__).resolve().parents[2] / "site"
expected_files = {"index.html", "style.css", "mark.svg"}
assert {file.name for file in root.iterdir()} == expected_files, "unexpected publish payload"


class Page(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.ids = set()
        self.links = []
        self.resources = []
        self.h1s = 0
        self.viewports = 0

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        assert tag not in {"form", "script", "iframe", "object", "embed"}
        assert not any(name.startswith("on") for name in attrs)
        if tag == "html":
            assert attrs.get("lang") == "ja"
        if tag == "meta" and attrs.get("name") == "viewport":
            self.viewports += 1
        if tag == "h1":
            self.h1s += 1
        if "id" in attrs:
            assert attrs["id"] not in self.ids
            self.ids.add(attrs["id"])
        if tag == "img":
            assert "alt" in attrs and "width" in attrs and "height" in attrs
        if tag == "a":
            self.links.append(attrs["href"])
        if tag in {"link", "img"}:
            self.resources.append(attrs["href" if tag == "link" else "src"])


page = Page()
page.feed((root / "index.html").read_text(encoding="utf-8"))
assert page.viewports == page.h1s == 1
assert set(page.resources) == {"./style.css", "./mark.svg"}
for link in page.links:
    if link.startswith("#"):
        assert link[1:] in page.ids, link
    elif link != "./":
        u = urlsplit(link)
        assert u.scheme == "https" and u.netloc == "github.com", link
        assert u.path == "/hk-pG/swallow" or u.path.startswith("/hk-pG/swallow/"), link
        repo_doc_prefix = "/hk-pG/swallow/blob/main/"
        if u.path.startswith(repo_doc_prefix):
            target = root.parent / u.path.removeprefix(repo_doc_prefix)
            assert target.is_file(), f"project documentation link has no source file: {link}"
css = (root / "style.css").read_text(encoding="utf-8")
assert "@media" in css and "url(" not in css and "@import" not in css
icon = ET.parse(root / "mark.svg").getroot()
assert icon.tag == "{http://www.w3.org/2000/svg}svg"
assert all(e.tag.rsplit("}", 1)[-1] in {"svg", "title", "rect", "path"} for e in icon.iter())
print("Swallow Pages: payload, subpath assets, anchors and script-free layout verified")
