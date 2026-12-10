package tn.hadconnect.cnam.attestation;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.HexFormat;
import tn.hadconnect.cnam.ws.StatutAccord;

/**
 * Issues "certified" attestations: SHA-256 over the canonical decision string
 * <pre>numeroAccord|matricule|statut|taux|montant(3 decimals)|horodatage(yyyy-MM-ddTHH:mm:ss.SSSZ, UTC)</pre>
 * e.g. {@code AP-20261210-1A2B3C4D|10234567-11|ACCORDE|100|1780.000|2026-12-10T09:15:30.123Z}.
 * Anyone holding the decision can re-hash it to verify the attestation.
 */
public class AttestationService {

    private static final DateTimeFormatter TS =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);

    private final String emetteur;

    public AttestationService(String emetteur) {
        this.emetteur = emetteur;
    }

    public String emetteur() {
        return emetteur;
    }

    public AttestationData attester(String numeroAccord, String matricule, StatutAccord statut, int taux,
                                    BigDecimal montant, Instant horodatage) {
        Instant ts = horodatage.truncatedTo(ChronoUnit.MILLIS);
        return new AttestationData(sha256(canonical(numeroAccord, matricule, statut, taux, montant, ts)), ts, emetteur);
    }

    public boolean verify(String hash, String numeroAccord, String matricule, StatutAccord statut, int taux,
                          BigDecimal montant, Instant horodatage) {
        String expected = attester(numeroAccord, matricule, statut, taux, montant, horodatage).hash();
        return MessageDigest.isEqual(expected.getBytes(StandardCharsets.US_ASCII),
                hash.getBytes(StandardCharsets.US_ASCII));
    }

    public static String canonical(String numeroAccord, String matricule, StatutAccord statut, int taux,
                                   BigDecimal montant, Instant horodatage) {
        return String.join("|", numeroAccord, matricule, statut.value(), Integer.toString(taux),
                montant.setScale(3, RoundingMode.HALF_UP).toPlainString(),
                TS.format(horodatage.truncatedTo(ChronoUnit.MILLIS)));
    }

    private static String sha256(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(md.digest(s.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
