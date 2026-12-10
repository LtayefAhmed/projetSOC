package tn.hadconnect.cnam.endpoint;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.GregorianCalendar;
import javax.xml.datatype.DatatypeConfigurationException;
import javax.xml.datatype.DatatypeConstants;
import javax.xml.datatype.DatatypeFactory;
import javax.xml.datatype.XMLGregorianCalendar;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.ws.server.endpoint.annotation.Endpoint;
import org.springframework.ws.server.endpoint.annotation.PayloadRoot;
import org.springframework.ws.server.endpoint.annotation.RequestPayload;
import org.springframework.ws.server.endpoint.annotation.ResponsePayload;
import tn.hadconnect.cnam.config.WebServiceConfig;
import tn.hadconnect.cnam.domain.Accord;
import tn.hadconnect.cnam.domain.AccordService;
import tn.hadconnect.cnam.domain.Assure;
import tn.hadconnect.cnam.rules.Decision;
import tn.hadconnect.cnam.ws.AccordPrealable;
import tn.hadconnect.cnam.ws.AnnulerAccordPrealableRequest;
import tn.hadconnect.cnam.ws.AnnulerAccordPrealableResponse;
import tn.hadconnect.cnam.ws.Attestation;
import tn.hadconnect.cnam.ws.ConsulterAccordPrealableRequest;
import tn.hadconnect.cnam.ws.ConsulterAccordPrealableResponse;
import tn.hadconnect.cnam.ws.DemanderAccordPrealableRequest;
import tn.hadconnect.cnam.ws.DemanderAccordPrealableResponse;
import tn.hadconnect.cnam.ws.SimulerPriseEnChargeRequest;
import tn.hadconnect.cnam.ws.SimulerPriseEnChargeResponse;
import tn.hadconnect.cnam.ws.VerifierEligibiliteAPCIRequest;
import tn.hadconnect.cnam.ws.VerifierEligibiliteAPCIResponse;

/** SOAP operations of spec 6.1 (namespace http://cnam.tn/had/v1). */
@Endpoint
public class CnamEndpoint {

    private static final String NS = WebServiceConfig.NAMESPACE;

    private final AccordService service;
    private final DatatypeFactory dtf;

    public CnamEndpoint(AccordService service) throws DatatypeConfigurationException {
        this.service = service;
        this.dtf = DatatypeFactory.newInstance();
    }

    @PayloadRoot(namespace = NS, localPart = "verifierEligibiliteAPCIRequest")
    @ResponsePayload
    public VerifierEligibiliteAPCIResponse verifierEligibiliteAPCI(@RequestPayload VerifierEligibiliteAPCIRequest req) {
        Assure a = service.assure(req.getMatriculeAssure());
        boolean droitsValides = a.droitsValides(service.today());
        String code = req.getCodeAPCI();
        boolean eligible = droitsValides
                && (code != null ? a.estInscritApci(code) : !a.getAffectionsApci().isEmpty());
        VerifierEligibiliteAPCIResponse res = new VerifierEligibiliteAPCIResponse();
        res.setEligible(eligible);
        res.setDroitsValides(droitsValides);
        res.setTauxPriseEnCharge(eligible ? 100 : droitsValides ? 80 : 0);
        res.setDateFinValidite(date(a.getDroitsValidesJusquau()));
        res.getAffectionsAPCI().addAll(a.getAffectionsApci());
        return res;
    }

    @PayloadRoot(namespace = NS, localPart = "demanderAccordPrealableRequest")
    @ResponsePayload
    public DemanderAccordPrealableResponse demanderAccordPrealable(@RequestPayload DemanderAccordPrealableRequest req) {
        Accord accord;
        try {
            accord = service.demander(req.getMatriculeAssure(), req.getTypePrestation(), req.getCodeAPCI(),
                    req.getDureeJours(), req.getActes(), req.getEquipements(), req.getReferenceDemande());
        } catch (DataIntegrityViolationException race) {
            // concurrent duplicate referenceDemande: the other request won, return its accord
            accord = service.parReference(req.getReferenceDemande()).orElseThrow(() -> race);
        }
        DemanderAccordPrealableResponse res = new DemanderAccordPrealableResponse();
        res.setAccord(toXml(accord));
        return res;
    }

    @PayloadRoot(namespace = NS, localPart = "consulterAccordPrealableRequest")
    @ResponsePayload
    public ConsulterAccordPrealableResponse consulterAccordPrealable(@RequestPayload ConsulterAccordPrealableRequest req) {
        ConsulterAccordPrealableResponse res = new ConsulterAccordPrealableResponse();
        res.setAccord(toXml(service.consulter(req.getNumeroAccord())));
        return res;
    }

    @PayloadRoot(namespace = NS, localPart = "annulerAccordPrealableRequest")
    @ResponsePayload
    public AnnulerAccordPrealableResponse annulerAccordPrealable(@RequestPayload AnnulerAccordPrealableRequest req) {
        AnnulerAccordPrealableResponse res = new AnnulerAccordPrealableResponse();
        res.setAccord(toXml(service.annuler(req.getNumeroAccord(), req.getMotif())));
        return res;
    }

    @PayloadRoot(namespace = NS, localPart = "simulerPriseEnChargeRequest")
    @ResponsePayload
    public SimulerPriseEnChargeResponse simulerPriseEnCharge(@RequestPayload SimulerPriseEnChargeRequest req) {
        Decision d = service.simuler(req.getMatriculeAssure(), req.getTypePrestation(), req.getCodeAPCI(),
                req.getDureeJours(), req.getActes(), req.getEquipements());
        SimulerPriseEnChargeResponse res = new SimulerPriseEnChargeResponse();
        res.setStatut(d.statut());
        res.setTauxApplique(d.taux());
        res.setMontantPrisEnCharge(d.montant());
        res.setMontantTotal(d.montantTotal());
        res.setMotifRefus(d.motifRefus());
        return res;
    }

    private AccordPrealable toXml(Accord a) {
        AccordPrealable x = new AccordPrealable();
        x.setNumeroAccord(a.getNumeroAccord());
        x.setMatriculeAssure(a.getMatricule());
        x.setTypePrestation(a.getTypePrestation());
        x.setStatut(a.getStatut());
        x.setTauxApplique(a.getTaux());
        x.setMontantPrisEnCharge(a.getMontant().setScale(3));
        x.setMotifRefus(a.getMotifRefus());
        x.setDateDecision(dateTime(a.getDateDecision()));
        Attestation att = new Attestation();
        att.setHash(a.getAttestationHash());
        att.setHorodatage(dateTime(a.getAttestationHorodatage()));
        att.setEmetteur(a.getAttestationEmetteur());
        x.setAttestation(att);
        return x;
    }

    private XMLGregorianCalendar dateTime(Instant i) {
        return dtf.newXMLGregorianCalendar(GregorianCalendar.from(i.atZone(ZoneOffset.UTC)));
    }

    private XMLGregorianCalendar date(LocalDate d) {
        return dtf.newXMLGregorianCalendarDate(d.getYear(), d.getMonthValue(), d.getDayOfMonth(),
                DatatypeConstants.FIELD_UNDEFINED);
    }
}
