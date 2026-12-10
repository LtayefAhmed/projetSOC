package tn.hadconnect.cnam.rules;

import java.math.BigDecimal;
import java.util.EnumMap;
import java.util.Map;
import java.util.Optional;
import tn.hadconnect.cnam.ws.LettreCle;

/** Snapshot of the tariff catalogue used by {@link CoverageRules}. Values in TND. */
public record Tarifs(Map<LettreCle, BigDecimal> lettresCles, Map<String, BigDecimal> equipementsParJour) {

    /** Simulated NGAP-style lettre-clé values (TND): C=45, V=55, AMI=8, K=10. */
    public static Map<LettreCle, BigDecimal> lettresClesParDefaut() {
        Map<LettreCle, BigDecimal> m = new EnumMap<>(LettreCle.class);
        m.put(LettreCle.C, new BigDecimal("45.000"));
        m.put(LettreCle.V, new BigDecimal("55.000"));
        m.put(LettreCle.AMI, new BigDecimal("8.000"));
        m.put(LettreCle.K, new BigDecimal("10.000"));
        return m;
    }

    public Tarifs {
        lettresCles = Map.copyOf(lettresCles);
        equipementsParJour = Map.copyOf(equipementsParJour);
    }

    public BigDecimal valeur(LettreCle lettreCle) {
        BigDecimal v = lettresCles.get(lettreCle);
        if (v == null) {
            throw new InvalidRequestException("Lettre-clé sans tarif: " + lettreCle);
        }
        return v;
    }

    public Optional<BigDecimal> tarifJournalier(String codeEquipement) {
        return Optional.ofNullable(equipementsParJour.get(codeEquipement));
    }
}
