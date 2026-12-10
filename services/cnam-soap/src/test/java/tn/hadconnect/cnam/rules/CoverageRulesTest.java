package tn.hadconnect.cnam.rules;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import tn.hadconnect.cnam.domain.Assure;
import tn.hadconnect.cnam.ws.Acte;
import tn.hadconnect.cnam.ws.Equipement;
import tn.hadconnect.cnam.ws.LettreCle;
import tn.hadconnect.cnam.ws.StatutAccord;
import tn.hadconnect.cnam.ws.TypePrestation;

class CoverageRulesTest {

    private static final LocalDate TODAY = LocalDate.of(2026, 12, 10);
    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-12-10T09:00:00Z"), ZoneOffset.UTC);

    private static final Tarifs TARIFS = new Tarifs(
            Map.of(LettreCle.C, new BigDecimal("45.000"), LettreCle.V, new BigDecimal("55.000"),
                    LettreCle.AMI, new BigDecimal("8.000"), LettreCle.K, new BigDecimal("10.000")),
            Map.of("OXY_CONC", new BigDecimal("25.000"), "PULSE_OX", new BigDecimal("3.000"),
                    "ODD_RATE", new BigDecimal("1.2345")));

    private final CoverageRules rules = new CoverageRules(TARIFS, CLOCK);

    private static final Assure APCI_VALID = new Assure("10234567-11", "Ben Salah", "Mohamed",
            TODAY.plusYears(1), Set.of("APCI-08"));
    private static final Assure NO_APCI_VALID = new Assure("10234569-33", "Jaziri", "Habib",
            TODAY.plusYears(1), Set.of());
    private static final Assure APCI_EXPIRED = new Assure("10234577-21", "Ayari", "Ridha",
            TODAY.minusDays(30), Set.of("APCI-08"));

    private static Acte acte(LettreCle l, int coef, int qte) {
        Acte a = new Acte();
        a.setLettreCle(l);
        a.setCoefficient(coef);
        a.setQuantite(qte);
        return a;
    }

    private static Equipement eq(String code, int jours) {
        Equipement e = new Equipement();
        e.setCode(code);
        e.setJoursLocation(jours);
        return e;
    }

    // V 1x10 = 550, AMI 2x30 = 480  -> actes 1030 ; OXY_CONC 25 x 30 = 750 -> total 1780
    private static final List<Acte> ACTES = List.of(acte(LettreCle.V, 1, 10), acte(LettreCle.AMI, 2, 30));
    private static final List<Equipement> EQ = List.of(eq("OXY_CONC", 30));

    @Test
    void apciLinkedHadIsFullyCovered() {
        Decision d = rules.decide(APCI_VALID, TypePrestation.HAD, "APCI-08", ACTES, EQ, 30);
        assertThat(d.statut()).isEqualTo(StatutAccord.ACCORDE);
        assertThat(d.taux()).isEqualTo(100);
        assertThat(d.montantTotal()).isEqualByComparingTo("1780");
        assertThat(d.montant()).isEqualTo(new BigDecimal("1780.000"));
        assertThat(d.motifRefus()).isNull();
    }

    @Test
    void nonApciHadIsCoveredAt80() {
        Decision d = rules.decide(NO_APCI_VALID, TypePrestation.HAD, null, ACTES, EQ, 30);
        assertThat(d.statut()).isEqualTo(StatutAccord.ACCORDE);
        assertThat(d.taux()).isEqualTo(80);
        assertThat(d.montant()).isEqualTo(new BigDecimal("1424.000"));
    }

    @Test
    void apciCodeTheInsuredIsNotEnrolledInCountsAsNonApci() {
        Decision d = rules.decide(APCI_VALID, TypePrestation.HAD, "APCI-12", ACTES, EQ, 30);
        assertThat(d.taux()).isEqualTo(80);
    }

    @Test
    void equipmentRentalNonApciIs50() {
        Decision d = rules.decide(NO_APCI_VALID, TypePrestation.EQUIPEMENT, null, List.of(),
                List.of(eq("PULSE_OX", 30)), 30);
        assertThat(d.statut()).isEqualTo(StatutAccord.ACCORDE);
        assertThat(d.taux()).isEqualTo(50);
        assertThat(d.montant()).isEqualTo(new BigDecimal("45.000"));
        assertThat(d.montantTotal()).isEqualByComparingTo("90");
    }

    @Test
    void equipmentRentalApciIs100() {
        Decision d = rules.decide(APCI_VALID, TypePrestation.EQUIPEMENT, "APCI-08", List.of(),
                List.of(eq("PULSE_OX", 30)), 30);
        assertThat(d.taux()).isEqualTo(100);
        assertThat(d.montant()).isEqualTo(new BigDecimal("90.000"));
    }

    @Test
    void emergencyTransportIsAccordedEvenWithExpiredRights() {
        // Anti-goal guard: billing never blocks emergency care.
        Decision d = rules.decide(APCI_EXPIRED, TypePrestation.TRANSPORT_URGENCE, null, List.of(), List.of(), 1);
        assertThat(d.statut()).isEqualTo(StatutAccord.ACCORDE);
        assertThat(d.taux()).isEqualTo(100);
        assertThat(d.motifRefus()).isNull();
    }

    @Test
    void emergencyTransportIsAccordedForNonApciInsured() {
        Decision d = rules.decide(NO_APCI_VALID, TypePrestation.TRANSPORT_URGENCE, null,
                List.of(acte(LettreCle.K, 5, 1)), List.of(), 1);
        assertThat(d.statut()).isEqualTo(StatutAccord.ACCORDE);
        assertThat(d.taux()).isEqualTo(100);
        assertThat(d.montant()).isEqualTo(new BigDecimal("50.000"));
    }

    @Test
    void hadWithExpiredRightsIsRefused() {
        Decision d = rules.decide(APCI_EXPIRED, TypePrestation.HAD, "APCI-08", ACTES, EQ, 30);
        assertThat(d.statut()).isEqualTo(StatutAccord.REFUSE);
        assertThat(d.motifRefus()).isEqualTo("DROITS_EXPIRES");
        assertThat(d.taux()).isZero();
        assertThat(d.montant()).isEqualTo(new BigDecimal("0.000"));
        assertThat(d.montantTotal()).isEqualByComparingTo("1780");
    }

    @Test
    void equipmentWithExpiredRightsIsRefused() {
        Decision d = rules.decide(APCI_EXPIRED, TypePrestation.EQUIPEMENT, "APCI-08", List.of(),
                List.of(eq("PULSE_OX", 10)), 10);
        assertThat(d.statut()).isEqualTo(StatutAccord.REFUSE);
        assertThat(d.motifRefus()).isEqualTo("DROITS_EXPIRES");
    }

    @Test
    void rightsValidUntilTodayAreStillValid() {
        Assure lastDay = new Assure("10000000-00", "X", "Y", TODAY, Set.of());
        assertThat(rules.decide(lastDay, TypePrestation.HAD, null, ACTES, List.of(), 30).statut())
                .isEqualTo(StatutAccord.ACCORDE);
    }

    @Test
    void amountIsRoundedToThreeDecimals() {
        // 1.2345 x 1 day x 100 % -> 1.235 (HALF_UP)
        Decision d = rules.decide(APCI_VALID, TypePrestation.EQUIPEMENT, "APCI-08", List.of(),
                List.of(eq("ODD_RATE", 1)), 1);
        assertThat(d.montant()).isEqualTo(new BigDecimal("1.235"));
        assertThat(d.montant().scale()).isEqualTo(3);
    }

    @Test
    void equipmentWithoutRentalDaysUsesRequestDuration() {
        Decision d = rules.decide(APCI_VALID, TypePrestation.EQUIPEMENT, "APCI-08", List.of(),
                List.of(eq("PULSE_OX", 0)), 7);
        assertThat(d.montant()).isEqualTo(new BigDecimal("21.000"));
    }

    @Test
    void unknownEquipmentCodeIsRejected() {
        assertThatThrownBy(() -> rules.decide(APCI_VALID, TypePrestation.EQUIPEMENT, "APCI-08", List.of(),
                List.of(eq("NOPE", 1)), 1))
                .isInstanceOf(InvalidRequestException.class)
                .hasMessageContaining("NOPE");
    }
}
