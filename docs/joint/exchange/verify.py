"""Independent verification. Python 3, requests, lxml, PyMuPDF, openpyxl, node on PATH."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import fitz
from lxml import etree as etree
import openpyxl
import requests

HERE = Path(__file__).resolve().parent
SCHEMA = "https://sanaregistry.org/files/service_management_xml_schemas/"
EXAMPLE = "https://raw.githubusercontent.com/cssAreaGH/CSSM-XML-InstanceExamples/main/CCSDS-902.2b1(CPIF)-Example-01"
SCHEDULE = "https://ccsds.org/Pubs/902x1b1c1.pdf"
XSD = [
    "902x02b1-CommsPlnInfo.xsd", "902x01b1TC1-SmplSchd.xsd",
    "902x12m1-SmCmnEnt-AbsEvnt.xsd", "902x12m1-SmCmnEnt-CmnClss.xsd",
    "902x12m1-SmCmnEnt-InfEntHdr.xsd", "902x13m1-AbsEvnt.xsd",
    "902x13m1-AbsEvnt-AbsParm.xsd", "902x13m1-AbsEvnt-TimCde.xsd",
]


def fetch(url):
    r = requests.get(url, timeout=30)
    r.raise_for_status()
    return r.content


def verify_xml(path):
    with ThreadPoolExecutor(8) as pool:
        for name, data in zip(XSD, pool.map(fetch, [SCHEMA+n for n in XSD])):
            (path/name).write_bytes(data)
    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
    cpif, sch = (etree.XMLSchema(etree.parse(str(path/x), parser)) for x in XSD[:2])
    cpif.assertValid(etree.parse(str(HERE/"occultation.xml"), parser))
    sch.assertValid(etree.parse(str(HERE/"schedule.xml"), parser))
    print("SANA XSD: exported CPIF and schedule fixture valid")
    cpif_example = path/"cpif.xml"
    cpif_example.write_bytes(fetch(EXAMPLE))
    cpif.assertValid(etree.parse(str(cpif_example), parser))
    with fitz.open(stream=fetch(SCHEDULE), filetype="pdf") as doc:
        full = "\n".join(page.get_text() for page in doc)
    # First package from Annex C.3.2, close the root before the PDF page break.
    first = full[full.index("<?xml version="):full.index("</scheduledPackage>")]+"</scheduledPackage></simpleSchedule>"
    schedule_example = path/"ss.xml"
    schedule_example.write_text(first, encoding="utf-8")
    raw = etree.parse(str(schedule_example), parser)
    if not sch.validate(raw):
        assert "XS-DS" in str(sch.error_log), sch.error_log
        print("PDF C.3.2 contains XS-DS, not in SANA enum. X-DS correction validated separately.")
        sch.assertValid(etree.fromstring(first.replace("XS-DS", "X-DS").encode(), parser))
    # The import subset preserves original band identifiers; the XML parser is not an XSD validator.
    js = """
      import {readCssm} from './src/viz/joint/exchangeXml.js'
      import {readFileSync} from 'node:fs'
      import assert from 'node:assert/strict'
      const [cpif,sch]=process.argv.slice(1).map(f=>readCssm(readFileSync(f,'utf8')))
      assert.deepEqual(cpif.rows.map(r=>r.kind),['retComms','fwdComms'])
      assert.equal(cpif.rows[0].startMs,Date.UTC(2022,3,1,16,30,27))
      assert.equal(cpif.rows[0].endMs,Date.UTC(2022,3,2,5,35,2))
      assert.equal(sch.rows[0].externalUser,'GAIA')
      assert.equal(sch.rows[0].startMs,Date.UTC(2016,4,13,3,32,52))
      console.log('CCSDS examples: CPIF and schedule successfully imported')
    """
    subprocess.run(["node","--input-type=module","-e",js,str(cpif_example),str(schedule_example)],
                   cwd=HERE.parents[2],check=True)


def verify_report():
    # Match the two AGI grammars independently, compare against an absolute UTC interval.
    def stamp(v):
        day, month, year, clock = v.split()
        i = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split().index(month)+1
        return datetime.fromisoformat(f"{year}-{i:02d}-{int(day):02d}T{clock}")
    for f in ["reference.int", "relative.int"]:
        version, begin, unit, start, body, end, last = (HERE/f).read_text(encoding="ascii").splitlines()
        assert version=="stk.v.8.0"
        assert (begin,start,end,last)==("BEGIN IntervalList","BEGIN Intervals","END Intervals","END IntervalList")
        if unit=="DateUnitAbrv UTCG":
            times=[stamp(v) for v in re.fullmatch(r'"([^"]+)" "([^"]+)"',body).groups()]
        else:
            assert unit.startswith("ScenarioEpoch ")
            base=stamp(unit.split(" ",1)[1])
            times=[base+timedelta(seconds=float(sec)) for sec in body.split()]
        assert times==[datetime(2026,8,18,23,59,57),datetime(2026,8,19,0,1,10,155000)]
    wb=openpyxl.load_workbook(HERE/"analysis.xlsx")
    assert len(wb.worksheets)>=11
    assert wb["逐用户统计"]["G2"].value==1
    assert wb["外部窗口"]["D2"].value==times[0]
    assert wb["外部窗口"]["E2"].value==times[1]
    assert wb["外部窗口"]["F2"].value==73.155
    assert all(cell.data_type!="f" for ws in wb for row in ws for cell in row)
    with fitz.open(HERE/"summary.pdf") as pages:
        assert len(pages)==2
        assert all("联合分析" in page.get_text() and "定点星" in page.get_text() for page in pages)
    print("Independent STK grammar, XLSX types, two-page PDF Chinese text verified")


if __name__=="__main__":
    verify_report()
    with TemporaryDirectory() as temp:
        verify_xml(Path(temp))
