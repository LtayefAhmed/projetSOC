package tn.hadconnect.cnam.rules;

import java.math.BigDecimal;
import tn.hadconnect.cnam.ws.StatutAccord;

/**
 * Outcome of the rules engine.
 *
 * @param taux         applied coverage rate in percent (0 when refused)
 * @param montant      amount covered by CNAM, scale 3
 * @param montantTotal gross amount before the coverage rate, scale 3
 */
public record Decision(StatutAccord statut, int taux, BigDecimal montant, BigDecimal montantTotal, String motifRefus) {}
