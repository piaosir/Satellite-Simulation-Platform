"""Independent fixture check. Fetch the two SANA schema sets, never URLs in input files."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from lxml import etree


BASE = "https://sanaregistry.org/r/ndmxml_unqualified/"
ROOT = Path(__file__).resolve().parents[1]


def fetch(name):
    if not name.startswith("ndmxml-") or not name.endswith(".xsd"):
        raise ValueError(name)
    with urlopen(BASE + name, timeout=15) as response:
        return response.read()


def verify(version, fixture):
    master = f"ndmxml-{version}.0.0-master-{version}.0.xsd"
    files = {}
    todo = {master}
    parser = etree.XMLParser(no_network=True, resolve_entities=False)
    while todo:
        with ThreadPoolExecutor(4) as pool:
            files.update(zip(todo, pool.map(fetch, todo)))
        todo = {
            Path(urlparse(loc).path).name
            for doc in files.values()
            for loc in etree.fromstring(doc, parser).xpath("//@schemaLocation")
        } - files.keys()

    class LocalSchema(etree.Resolver):
        def resolve(self, url, pub, context):
            return self.resolve_string(files[Path(urlparse(url).path).name], context)

    local = etree.XMLParser(no_network=True, resolve_entities=False)
    local.resolvers.add(LocalSchema())
    schema = etree.XMLSchema(etree.fromstring(files[master], local))
    schema.assertValid(etree.parse(str(ROOT / fixture), parser))
    print(f"{fixture} OK ({master}, {len(files)} XSD files)")


if __name__ == "__main__":
    verify(2, "ISS-omm-xml.xml")
    verify(3, "ISS-ccsds-oem-xml.xml")
