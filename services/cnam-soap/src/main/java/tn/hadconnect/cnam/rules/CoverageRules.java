package tn.hadconnect.cnam.rules;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import java.util.function.Supplier;
import tn.hadconnect.cnam.domain.Assure;
import tn.hadconnect.cnam.ws.Acte;
import tn.hadconnect.cnam.ws.Equipement;
import tn.hadconnect.cnam.ws.StatutAccord;
import tn.hadconnect.cnam.ws.TypePrestation;

/**
 * Simulated CNAM coverage rules (spec 6.1).
 * <ul>
 *   <li>{@code TRANSPORT_URGENCE}: always ACCORDE at 100 %, whatever the rights — billing never blocks emergency care.</li>
 *   <li>Expired rights (HAD / EQUIPEMENT): REFUSE, motifRefus {@code DROITS_EXPIRES}, taux 0.</li>
 *   <li>HAD: 100 % if the request's codeAPCI is one the insured is enrolled in, else 80 %.</li>
 *   <li>EQUIPEMENT: 100 % if APCI-linked, else 50 %.</li>
 * </ul>
 * montantTotal = Σ(coefficient × valeur lettre-clé × quantité) + Σ(tarif journalier × jours);
 * montant = montantTotal × taux / 100, HALF_UP to 3 decimals (millimes).
 * Equipment days = {@code joursLocation} when &gt; 0, else the request's {@code dureeJours}.
 */
public class CoverageRules {

    public static final String MOTIF_DROITS_EXPIRES = "DROITS_EXPIRES";

    private final Supplier<Tarifs> tarifs;
    private final Clock clock;

    public CoverageRules(Tarifs tarifs, Clock clock) {
        this(() -> tarifs, clock);
    }

    public CoverageRules(Supplier<Tarifs> tarifs, Clock clock) {
        this.tarifs = tarifs;
        this.clock = clock;
    }

    public Decision decide(Assure a, TypePrestation t, String codeAPCI, List<Acte> actes, List<Equipement> eq, int jours) {
        Tarifs tf = tarifs.get();
        BigDecimal total = brut(tf, actes, eq, jours); // unrounded; rounding happens once, at the end
        LocalDate today = LocalDate.now(clock);

        if (t == TypePrestation.TRANSPORT_URGENCE) {
            return accorde(100, total);
        }
        if (!a.droitsValides(today)) {
            return new Decision(StatutAccord.REFUSE, 0, scale(BigDecimal.ZERO), scale(total), MOTIF_DROITS_EXPIRES);
        }
        boolean apci = a.estInscritApci(codeAPCI);
        int taux = switch (t) {
            case HAD -> apci ? 100 : 80;
            case EQUIPEMENT -> apci ? 100 : 50;
            case TRANSPORT_URGENCE -> 100;
        };
        return accorde(taux, total);
    }

    private static Decision accorde(int taux, BigDecimal total) {
        BigDecimal montant = scale(total.multiply(BigDecimal.valueOf(taux)).divide(BigDecimal.valueOf(100)));
        return new Decision(StatutAccord.ACCORDE, taux, montant, scale(total), null);
    }

    private static BigDecimal brut(Tarifs tf, List<Acte> actes, List<Equipement> eq, int jours) {
        BigDecimal sum = BigDecimal.ZERO;
        for (Acte acte : actes == null ? List.<Acte>of() : actes) {
            sum = sum.add(tf.valeur(acte.getLettreCle())
                    .multiply(BigDecimal.valueOf(acte.getCoefficient()))
                    .multiply(BigDecimal.valueOf(acte.getQuantite())));
        }
        for (Equipement e : eq == null ? List.<Equipement>of() : eq) {
            BigDecimal rate = tf.tarifJournalier(e.getCode())
                    .orElseThrow(() -> new InvalidRequestException("Equipement inconnu: " + e.getCode()));
            int days = e.getJoursLocation() > 0 ? e.getJoursLocation() : Math.max(jours, 0);
            sum = sum.add(rate.multiply(BigDecimal.valueOf(days)));
        }
        return sum;
    }

    private static BigDecimal scale(BigDecimal v) {
        return v.setScale(3, RoundingMode.HALF_UP);
    }
}
