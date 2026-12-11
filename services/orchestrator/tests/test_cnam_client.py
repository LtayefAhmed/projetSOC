"""Real zeep client against the exported WSDL, with a capturing transport (no network)."""
import os
from pathlib import Path

import requests
from lxml import etree
from zeep.transports import Transport

from app.clients.cnam import CnamClient
from app.deps import Settings
from app.logging_setup import request_id_var

NS = "http://cnam.tn/had/v1"
WSSE = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"
_contracts = os.environ.get("CONTRACTS_DIR")
WSDL = (Path(_contracts) if _contracts else Path(__file__).resolve().parents[3] / "contracts") / "soap" / "cnam-had.wsdl"

CANNED = f"""<?xml version="1.0" encoding="UTF-8"?>
<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/"><SOAP-ENV:Body>
<ns2:verifierEligibiliteAPCIResponse xmlns:ns2="{NS}"><ns2:eligible>true</ns2:eligible><ns2:droitsValides>true</ns2:droitsValides>
<ns2:tauxPriseEnCharge>100</ns2:tauxPriseEnCharge><ns2:dateFinValidite>2027-12-10</ns2:dateFinValidite>
<ns2:affectionsAPCI>APCI-08</ns2:affectionsAPCI></ns2:verifierEligibiliteAPCIResponse></SOAP-ENV:Body></SOAP-ENV:Envelope>""".encode()


class CapturingTransport(Transport):
    sent = None

    def post_xml(self, address, envelope, headers):
        CapturingTransport.sent = envelope
        r = requests.Response()
        r.status_code, r._content, r.encoding = 200, CANNED, "utf-8"
        r.headers["Content-Type"] = "text/xml; charset=utf-8"
        return r


async def test_soap_call_carries_request_id_header_and_username_token():
    client = CnamClient(Settings(), wsdl=str(WSDL), transport=CapturingTransport())
    token = request_id_var.set("rid-123")
    try:
        res = await client.verifier_eligibilite("10234575-99", "APCI-08")
    finally:
        request_id_var.reset(token)
    assert res["eligible"] is True and res["tauxPriseEnCharge"] == 100
    header = CapturingTransport.sent.find("{http://schemas.xmlsoap.org/soap/envelope/}Header")
    assert header.find(f"{{{NS}}}RequestId").text == "rid-123"
    assert header.find(f".//{{{WSSE}}}Username").text == "orchestrator"
