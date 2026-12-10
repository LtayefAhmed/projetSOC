"""CNAM SOAP client (zeep) with WS-Security UsernameToken and a RequestId header for correlation."""
import asyncio
from decimal import Decimal

from lxml import etree
from zeep import Client, Settings as ZeepSettings
from zeep.helpers import serialize_object
from zeep.transports import Transport
from zeep.wsse.username import UsernameToken

from app.consul import resolve
from app.logging_setup import request_id_var

NS = "http://cnam.tn/had/v1"
TIMEOUT_S = 5


def _plain(v):
    """zeep objects -> plain JSON-able dicts (Decimal -> str, dates -> iso)."""
    v = serialize_object(v, target_cls=dict)
    if isinstance(v, dict):
        return {k: _plain(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_plain(x) for x in v]
    if isinstance(v, Decimal):
        return str(v)
    if hasattr(v, "isoformat"):
        return v.isoformat()
    return v


def _unwrap(res, key: str):
    d = _plain(res)
    if isinstance(d, dict) and key in d and isinstance(d[key], dict):
        return d[key]
    return d


class CnamClient:
    def __init__(self, settings, wsdl: str | None = None, transport: Transport | None = None):
        self.s = settings
        self._wsdl, self._transport = wsdl, transport  # injectable for tests (exported contracts/soap/cnam.wsdl)
        self._client: Client | None = None
        self._target: str | None = None

    def _get(self) -> Client:
        target = self._wsdl or resolve("cnam-soap", 8080)
        if self._client is None or target != self._target:
            transport = self._transport or Transport(timeout=TIMEOUT_S, operation_timeout=TIMEOUT_S)
            self._client = Client(self._wsdl or f"http://{target}/ws/cnam.wsdl", transport=transport,
                                  wsse=UsernameToken(self.s.cnam_ws_user, self.s.cnam_ws_password),
                                  settings=ZeepSettings(strict=False, xml_huge_tree=False))
            self._target = target
        return self._client

    def _headers(self):
        rid = request_id_var.get()
        if not rid:
            return None
        el = etree.Element(f"{{{NS}}}RequestId", nsmap={"cnam": NS})  # raw lxml element: zeep appends it to soap:Header
        el.text = rid
        return [el]

    async def _call(self, op: str, **kwargs):
        rid_headers = self._headers()

        def run():
            svc = self._get().service
            fn = getattr(svc, op)
            return fn(**kwargs, _soapheaders=rid_headers) if rid_headers else fn(**kwargs)

        return await asyncio.to_thread(run)

    async def verifier_eligibilite(self, matricule: str, code_apci: str | None) -> dict:
        args = {"matriculeAssure": matricule}
        if code_apci:
            args["codeAPCI"] = code_apci
        return _plain(await self._call("verifierEligibiliteAPCI", **args))

    async def demander_accord(self, matricule, type_prestation, code_apci, duree_jours, actes, equipements, reference) -> dict:
        args = {"matriculeAssure": matricule, "typePrestation": type_prestation, "dureeJours": duree_jours,
                "actes": actes, "equipements": equipements, "referenceDemande": reference}
        if code_apci:
            args["codeAPCI"] = code_apci
        return _unwrap(await self._call("demanderAccordPrealable", **args), "accord")

    async def annuler_accord(self, numero: str, motif: str) -> dict:
        return _unwrap(await self._call("annulerAccordPrealable", numeroAccord=numero, motif=motif), "accord")

    async def simuler(self, matricule, type_prestation, code_apci, duree_jours, actes, equipements) -> dict:
        args = {"matriculeAssure": matricule, "typePrestation": type_prestation, "dureeJours": duree_jours,
                "actes": actes, "equipements": equipements}
        if code_apci:
            args["codeAPCI"] = code_apci
        return _plain(await self._call("simulerPriseEnCharge", **args))
