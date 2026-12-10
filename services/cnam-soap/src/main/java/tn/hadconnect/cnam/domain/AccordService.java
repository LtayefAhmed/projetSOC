package tn.hadconnect.cnam.domain;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tn.hadconnect.cnam.attestation.AttestationData;
import tn.hadconnect.cnam.attestation.AttestationService;
import tn.hadconnect.cnam.endpoint.CnamFaultException;
import tn.hadconnect.cnam.rules.CoverageRules;
import tn.hadconnect.cnam.rules.Decision;
import tn.hadconnect.cnam.ws.Acte;
import tn.hadconnect.cnam.ws.Equipement;
import tn.hadconnect.cnam.ws.StatutAccord;
import tn.hadconnect.cnam.ws.TypePrestation;

/** Prior-authorisation lifecycle: decide (idempotent on referenceDemande), consult, cancel (idempotent). */
@Service
public class AccordService {

    private static final Logger log = LoggerFactory.getLogger(AccordService.class);
    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("yyyyMMdd").withZone(ZoneOffset.UTC);

    private final AssureRepository assures;
    private final AccordRepository accords;
    private final CoverageRules rules;
    private final AttestationService attestations;
    private final Clock clock;

    public AccordService(AssureRepository assures, AccordRepository accords, CoverageRules rules,
                         AttestationService attestations, Clock clock) {
        this.assures = assures;
        this.accords = accords;
        this.rules = rules;
        this.attestations = attestations;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public Assure assure(String matricule) {
        return assures.findById(matricule).orElseThrow(() -> CnamFaultException.assureInconnu(matricule));
    }

    public LocalDate today() {
        return LocalDate.now(clock);
    }

    @Transactional(readOnly = true)
    public Optional<Accord> parReference(String referenceDemande) {
        return referenceDemande == null || referenceDemande.isBlank()
                ? Optional.empty() : accords.findByReferenceDemande(referenceDemande);
    }

    @Transactional
    public Accord demander(String matricule, TypePrestation type, String codeApci, int dureeJours,
                           List<Acte> actes, List<Equipement> equipements, String referenceDemande) {
        Optional<Accord> existing = parReference(referenceDemande);
        if (existing.isPresent()) {
            log.info("accord {} returned for existing referenceDemande", existing.get().getNumeroAccord());
            return existing.get();
        }
        Assure assure = assure(matricule);
        Decision d = rules.decide(assure, type, codeApci, actes, equipements, dureeJours);
        Instant now = Instant.now(clock).truncatedTo(ChronoUnit.MILLIS);
        String numero = "AP-" + DAY.format(now) + "-"
                + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(Locale.ROOT);
        Accord accord = new Accord(numero, blankToNull(referenceDemande), matricule, type, codeApci, d.statut(),
                d.taux(), d.montant(), d.montantTotal(), d.motifRefus(), dureeJours, now);
        AttestationData att = attestations.attester(numero, matricule, d.statut(), d.taux(), d.montant(), now);
        accord.attester(att.hash(), att.horodatage(), att.emetteur());
        accords.saveAndFlush(accord);
        log.info("accord {} {} type={} taux={} montant={}", numero, d.statut(), type, d.taux(), d.montant());
        return accord;
    }

    @Transactional(readOnly = true)
    public Accord consulter(String numeroAccord) {
        return accords.findById(numeroAccord).orElseThrow(() -> CnamFaultException.accordIntrouvable(numeroAccord));
    }

    /** Saga compensation. Cancelling an already cancelled accord returns it unchanged (idempotent). */
    @Transactional
    public Accord annuler(String numeroAccord, String motif) {
        Accord accord = accords.findById(numeroAccord)
                .orElseThrow(() -> CnamFaultException.accordIntrouvable(numeroAccord));
        if (accord.getStatut() == StatutAccord.ANNULE) {
            log.info("accord {} already ANNULE (idempotent cancel)", numeroAccord);
            return accord;
        }
        accord.annuler(motif);
        AttestationData att = attestations.attester(numeroAccord, accord.getMatricule(), StatutAccord.ANNULE,
                accord.getTaux(), accord.getMontant(), Instant.now(clock));
        accord.attester(att.hash(), att.horodatage(), att.emetteur());
        log.info("accord {} ANNULE motif={}", numeroAccord, motif);
        return accords.saveAndFlush(accord);
    }

    @Transactional(readOnly = true)
    public Decision simuler(String matricule, TypePrestation type, String codeApci, int dureeJours,
                            List<Acte> actes, List<Equipement> equipements) {
        return rules.decide(assure(matricule), type, codeApci, actes, equipements, dureeJours);
    }

    private static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s;
    }
}
