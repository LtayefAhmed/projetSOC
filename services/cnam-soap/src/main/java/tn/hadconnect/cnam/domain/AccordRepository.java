package tn.hadconnect.cnam.domain;

import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;

public interface AccordRepository extends JpaRepository<Accord, String> {
    Optional<Accord> findByReferenceDemande(String referenceDemande);
}
