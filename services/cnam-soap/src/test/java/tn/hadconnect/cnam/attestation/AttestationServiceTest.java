package tn.hadconnect.cnam.attestation;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import tn.hadconnect.cnam.ws.StatutAccord;

class AttestationServiceTest {

    private final AttestationService service = new AttestationService("CNAM-HAD-SIM");

    private static final Instant TS = Instant.parse("2026-12-10T09:15:30.123Z");

    private AttestationData base() {
        return service.attester("AP-20261210-0001", "10234567-11", StatutAccord.ACCORDE, 100,
                new BigDecimal("1780.000"), TS);
    }

    @Test
    void sameDecisionGivesSameHash() {
        assertThat(base().hash()).isEqualTo(base().hash());
        // scale-insensitive: 1780 and 1780.000 are the same amount
        assertThat(service.attester("AP-20261210-0001", "10234567-11", StatutAccord.ACCORDE, 100,
                new BigDecimal("1780"), TS).hash()).isEqualTo(base().hash());
    }

    @Test
    void hashIs64LowercaseHexChars() {
        assertThat(base().hash()).matches("[0-9a-f]{64}");
    }

    @Test
    void anyFieldChangeChangesTheHash() {
        String h = base().hash();
        assertThat(service.attester("AP-20261210-0002", "10234567-11", StatutAccord.ACCORDE, 100,
                new BigDecimal("1780.000"), TS).hash()).isNotEqualTo(h);
        assertThat(service.attester("AP-20261210-0001", "10234568-22", StatutAccord.ACCORDE, 100,
                new BigDecimal("1780.000"), TS).hash()).isNotEqualTo(h);
        assertThat(service.attester("AP-20261210-0001", "10234567-11", StatutAccord.ANNULE, 100,
                new BigDecimal("1780.000"), TS).hash()).isNotEqualTo(h);
        assertThat(service.attester("AP-20261210-0001", "10234567-11", StatutAccord.ACCORDE, 80,
                new BigDecimal("1780.000"), TS).hash()).isNotEqualTo(h);
        assertThat(service.attester("AP-20261210-0001", "10234567-11", StatutAccord.ACCORDE, 100,
                new BigDecimal("1780.001"), TS).hash()).isNotEqualTo(h);
        assertThat(service.attester("AP-20261210-0001", "10234567-11", StatutAccord.ACCORDE, 100,
                new BigDecimal("1780.000"), TS.plusMillis(1)).hash()).isNotEqualTo(h);
    }

    @Test
    void canonicalFormIsDocumentedAndVerifiable() {
        assertThat(AttestationService.canonical("AP-1", "10234567-11", StatutAccord.ACCORDE, 100,
                new BigDecimal("1780"), TS))
                .isEqualTo("AP-1|10234567-11|ACCORDE|100|1780.000|2026-12-10T09:15:30.123Z");
        AttestationData a = base();
        assertThat(a.emetteur()).isEqualTo("CNAM-HAD-SIM");
        assertThat(a.horodatage()).isEqualTo(TS);
        assertThat(service.verify(a.hash(), "AP-20261210-0001", "10234567-11", StatutAccord.ACCORDE, 100,
                new BigDecimal("1780.000"), TS)).isTrue();
        assertThat(service.verify(a.hash(), "AP-20261210-0001", "10234567-11", StatutAccord.REFUSE, 100,
                new BigDecimal("1780.000"), TS)).isFalse();
    }

    @Test
    void sub_millisecondPrecisionIsTruncated() {
        // the canonical timestamp is millisecond precision, so a DB round-trip cannot break verification
        AttestationData a = service.attester("AP-1", "10234567-11", StatutAccord.ACCORDE, 100,
                BigDecimal.ONE, Instant.parse("2026-12-10T09:15:30.123456789Z"));
        assertThat(a.horodatage()).isEqualTo(TS);
    }
}
