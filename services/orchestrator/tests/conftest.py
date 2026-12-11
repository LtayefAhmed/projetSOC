import asyncio
import json
import os
from pathlib import Path

import pytest

from app.db import Store, init_db, make_engine
from app.deps import Deps, Settings
from app.models import AlertEvent


def _seed_path() -> Path:
    env = os.environ.get("SEED_FILE")
    if env and Path(env).exists():
        return Path(env)
    for parent in Path(__file__).resolve().parents:
        p = parent / "contracts" / "seed" / "seed.json"
        if p.exists():
            return p
    raise FileNotFoundError("seed.json")


SEED = json.loads(_seed_path().read_text(encoding="utf-8"))
PATIENTS = {p["code"]: p for p in SEED["patients"]}


class FakeCnam:
    def __init__(self):
        self.calls: list[tuple] = []
        self.transport_delay_s = 0.0
        self.fail_transport = False

    def _patient(self, matricule):
        return next(p for p in SEED["patients"] if p["matriculeAssure"] == matricule)

    async def verifier_eligibilite(self, matricule, code_apci):
        self.calls.append(("verifierEligibiliteAPCI", matricule))
        p = self._patient(matricule)
        valid = p["cnamCase"] != "EXPIRED"
        return {"eligible": valid and p["cnamCase"] == "VALID" and bool(p["codeAPCI"]), "droitsValides": valid, "tauxPriseEnCharge": 100 if p["codeAPCI"] else 80}

    async def demander_accord(self, matricule, type_prestation, code_apci, duree_jours, actes, equipements, reference):
        self.calls.append(("demanderAccordPrealable", type_prestation, reference))
        if type_prestation == "TRANSPORT_URGENCE":
            if self.transport_delay_s:
                await asyncio.sleep(self.transport_delay_s)
            if self.fail_transport:
                raise ConnectionError("cnam down")
            return {"numeroAccord": f"ACC-T-{reference}", "statut": "ACCORDE", "tauxApplique": 100, "montantPrisEnCharge": "0", "motifRefus": None}
        p = self._patient(matricule)
        if p["cnamCase"] == "EXPIRED":
            return {"numeroAccord": f"ACC-{reference}", "statut": "REFUSE", "tauxApplique": 0, "montantPrisEnCharge": "0", "motifRefus": "DROITS_EXPIRES"}
        return {"numeroAccord": f"ACC-{reference}", "statut": "ACCORDE", "tauxApplique": 100 if p["codeAPCI"] else 80, "montantPrisEnCharge": "1234.000", "motifRefus": None}

    async def annuler_accord(self, numero, motif):
        self.calls.append(("annulerAccordPrealable", numero))
        return {"statut": "ANNULE"}

    async def simuler(self, matricule, type_prestation, code_apci, duree_jours, actes, equipements):
        p = self._patient(matricule)
        return {"statut": "ACCORDE", "tauxApplique": 100 if p["codeAPCI"] else 80, "montantPrisEnCharge": "100.000", "montantTotal": "125.000"}


class FakePortal:
    def __init__(self):
        self.calls: list[tuple] = []
        self._n = 0
        self.fail_interventions: dict[str, int] = {}   # type -> how many more attempts fail
        self.fail_delivery_after = None                  # fail every delivery after this many succeeded
        self._keys: dict[str, dict] = {}                 # idempotency replay, like care-portal

    def _id(self):
        self._n += 1
        return f"id-{self._n}"

    async def get_patient(self, patient_id):
        self.calls.append(("get_patient", patient_id))
        p = next(p for p in SEED["patients"] if p["id"] == patient_id)
        return {k: p[k] for k in ("id", "code", "firstName", "lastName", "pathology", "codeAPCI", "matriculeAssure", "wardId")}

    async def create_home_visit(self, patient_id, body, idempotency_key):
        self.calls.append(("create_home_visit", patient_id, idempotency_key))
        return self._keys.setdefault(idempotency_key, {"id": self._id(), **body})

    async def cancel_home_visit(self, patient_id, visit_id):
        self.calls.append(("cancel_home_visit", visit_id))

    async def create_delivery(self, patient_id, body, idempotency_key):
        self.calls.append(("create_delivery", patient_id, idempotency_key))
        if idempotency_key in self._keys:
            return self._keys[idempotency_key]
        done = len([k for k in self._keys if ":delivery:" in k])
        if self.fail_delivery_after is not None and done >= self.fail_delivery_after:
            self.fail_delivery_after = None
            raise ConnectionError("care-portal unavailable")
        return self._keys.setdefault(idempotency_key, {"id": self._id(), **body})

    async def cancel_delivery(self, patient_id, delivery_id):
        self.calls.append(("cancel_delivery", delivery_id))

    async def create_intervention(self, body, idempotency_key):
        self.calls.append(("create_intervention", body["type"], idempotency_key))
        if self.fail_interventions.get(body["type"], 0) > 0:
            self.fail_interventions[body["type"]] -= 1
            raise ConnectionError("care-portal restarting")
        return {"id": self._id(), **body, "status": "REQUESTED"}


class FakeWard:
    def __init__(self):
        self.calls: list[tuple] = []
        self.admitted: set[str] = set()
        self.sheets: dict[str, dict] = {}
        self.admit_commits_then_fails = False
        self.admit_hangs: asyncio.Event | None = None

    async def is_admitted(self, patient_id):
        return patient_id in self.admitted

    async def admit(self, patient_id, ward_id, device_id, workflow_id):
        self.calls.append(("admitPatient", patient_id, workflow_id))
        if self.admit_hangs is not None:
            await self.admit_hangs.wait()
        self.admitted.add(patient_id)
        if self.admit_commits_then_fails:
            self.admit_commits_then_fails = False
            raise TimeoutError("response lost after commit")
        return {"id": f"adm-{workflow_id}", "bedNumber": 5}

    async def discharge(self, admission_id):
        self.calls.append(("dischargePatient", admission_id))

    async def upsert_sheet(self, sheet):
        self.calls.append(("upsertInterventionSheet", sheet["alertId"], sheet["level"]))
        self.sheets[sheet["alertId"]] = sheet
        return sheet


class FakeTelemetry:
    def __init__(self):
        self.calls: list[tuple] = []
        self.fail_provision = False
        self.provision_commits_then_fails = False
        self.streams: list = []          # list of lists of AlertEvent / Exception, one per subscribe call
        self.subscribe_args: list[int] = []

    async def provision(self, patient_id, device_type, thresholds, idempotency_key):
        self.calls.append(("ProvisionDevice", patient_id, idempotency_key))
        if self.fail_provision:
            raise ConnectionError("telemetry unavailable")
        if self.provision_commits_then_fails:
            self.provision_commits_then_fails = False
            raise TimeoutError("deadline exceeded after commit")
        return {"device_id": f"dev-{patient_id[-4:]}", "device_token": "tok"}

    async def decommission(self, device_id):
        self.calls.append(("DecommissionDevice", device_id))

    async def latest_vitals(self, patient_id):
        self.calls.append(("GetLatestVitals", patient_id))
        return {"heart_rate": 120, "spo2": 90, "news2_total": 7}

    async def subscribe_alerts(self, since_event_seq):
        self.subscribe_args.append(since_event_seq)
        items = self.streams.pop(0) if self.streams else []
        for it in items:
            if isinstance(it, Exception):
                raise it
            yield it
        if not self.streams:
            await asyncio.sleep(3600)  # stay connected (live tail)


def alert(alert_id, type_="NEWS2_MEDIUM", status="OPEN", seq=None, patient="P01", movement_after=False, news2=5, raised_at=None):
    return AlertEvent(
        alert_id=alert_id, patient_id=PATIENTS[patient]["id"], device_id="d1", type=type_, status=status,
        news2_total=news2, detail="", fall_movement_after=movement_after, acknowledged_by="nurse1" if status != "OPEN" else "",
        event_seq=seq if seq is not None else alert_id, raised_at=raised_at,
    )


@pytest.fixture
def store(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'orch.db'}")
    init_db(engine)
    return Store(engine)


@pytest.fixture
def deps(store):
    return Deps(
        store=store, cnam=FakeCnam(), portal=FakePortal(), ward=FakeWard(), telemetry=FakeTelemetry(),
        settings=Settings(escalation_timeout_s=0.1, auth_mode="dev", background=False),
    )
