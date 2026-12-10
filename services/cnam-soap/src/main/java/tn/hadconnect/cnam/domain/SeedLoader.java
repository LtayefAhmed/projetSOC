package tn.hadconnect.cnam.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.LocalDate;
import java.util.Map;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import tn.hadconnect.cnam.rules.Tarifs;

/**
 * Loads the CNAM slice of contracts/seed/seed.json idempotently (upsert by natural key) at startup:
 * one insured person per patient (cnamCase VALID: rights +1 year, EXPIRED: rights ended 30 days ago,
 * NO_APCI: no enrolment), the APCI catalogue, lettres-clés and equipment daily rates.
 */
@Component
public class SeedLoader implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(SeedLoader.class);

    private static final Map<String, String> APCI_LIBELLES = Map.of(
            "APCI-03", "Diabète (type 1 et type 2)",
            "APCI-08", "Insuffisance cardiaque grave",
            "APCI-12", "Insuffisance respiratoire chronique grave (BPCO)");
    private static final Map<String, String> LETTRES_LIBELLES = Map.of(
            "C", "Consultation", "V", "Visite à domicile", "AMI", "Acte infirmier", "K", "Acte technique");

    private final String seedFile;
    private final AssureRepository assures;
    private final AffectionApciRepository affections;
    private final EquipementTarifRepository equipements;
    private final LettreCleTarifRepository lettres;
    private final Clock clock;
    private final ObjectMapper json = new ObjectMapper();

    public SeedLoader(@Value("${cnam.seed-file}") String seedFile, AssureRepository assures,
                      AffectionApciRepository affections, EquipementTarifRepository equipements,
                      LettreCleTarifRepository lettres, Clock clock) {
        this.seedFile = seedFile;
        this.assures = assures;
        this.affections = affections;
        this.equipements = equipements;
        this.lettres = lettres;
        this.clock = clock;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) throws Exception {
        Tarifs.lettresClesParDefaut().forEach((l, v) ->
                lettres.save(new LettreCleTarif(l.value(), LETTRES_LIBELLES.getOrDefault(l.value(), l.value()), v)));

        Path path = Path.of(seedFile);
        if (!Files.isReadable(path)) {
            log.warn("seed file {} not readable: no insured persons loaded", path.toAbsolutePath());
            return;
        }
        JsonNode root = json.readTree(path.toFile());
        LocalDate today = LocalDate.now(clock);

        for (JsonNode e : root.path("equipment")) {
            equipements.save(new EquipementTarif(e.path("code").asText(), e.path("label").asText(),
                    new BigDecimal(e.path("dailyRate").asText())));
        }
        int n = 0;
        for (JsonNode p : root.path("patients")) {
            String cnamCase = p.path("cnamCase").asText("VALID");
            String code = p.path("codeAPCI").isTextual() ? p.path("codeAPCI").asText() : null;
            if (code != null) {
                affections.save(new AffectionApci(code, APCI_LIBELLES.getOrDefault(code, "Affection " + code)));
            }
            LocalDate droits = "EXPIRED".equals(cnamCase) ? today.minusDays(30) : today.plusYears(1);
            Set<String> apci = code == null || "NO_APCI".equals(cnamCase) ? Set.of() : Set.of(code);
            assures.save(new Assure(p.path("matriculeAssure").asText(), p.path("lastName").asText(),
                    p.path("firstName").asText(), droits, apci));
            n++;
        }
        log.info("seed loaded from {}: {} insured persons, {} equipment tariffs", path, n, equipements.count());
    }
}
