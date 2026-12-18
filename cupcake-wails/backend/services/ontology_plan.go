package services

import (
	"fmt"

	"github.com/noatgnu/cupcake-webgui/cupcake-wails/backend/models"
)

type ManagementInvocation struct {
	Label   string
	Command string
	Args    []string
}

var oboOntologies = map[string]string{
	"mondo":  "MONDO",
	"uberon": "UBERON",
	"ncbi":   "NCBI Taxonomy",
	"chebi":  "ChEBI",
	"psims":  "PSI-MS",
	"cell":   "Cell Ontology",
	"bto":    "BRENDA Tissue Ontology",
	"doid":   "Disease Ontology",
}

var separateLoaders = map[string]ManagementInvocation{
	"species":        {Label: "Loading UniProt species...", Command: "load_species"},
	"tissue":         {Label: "Loading UniProt tissue...", Command: "load_tissue"},
	"humanDisease":   {Label: "Loading UniProt human disease...", Command: "load_human_disease"},
	"subcellularLoc": {Label: "Loading UniProt subcellular location...", Command: "load_subcellular_location"},
	"msVocab":        {Label: "Loading MS controlled vocabulary...", Command: "load_ms_term"},
	"unimod":         {Label: "Loading Unimod modifications...", Command: "load_ms_mod"},
}

const OntologySourceSnapshot = "snapshot"

var snapshotTables = map[string]string{
	"mondo":          "mondo",
	"uberon":         "uberon",
	"ncbi":           "ncbi_taxonomy",
	"chebi":          "chebi",
	"psims":          "psi_ms",
	"cell":           "cell_ontology",
	"bto":            "bto",
	"doid":           "doid",
	"species":        "species",
	"tissue":         "tissue",
	"humanDisease":   "human_disease",
	"subcellularLoc": "subcellular_location",
	"msVocab":        "ms_unique_vocabularies",
	"unimod":         "unimod",
}

func snapshotPlan(types []string) ([]ManagementInvocation, error) {
	args := []string{"--dataset", "ontology"}
	label := "Importing every ontology from the prebuilt snapshot..."
	seen := map[string]bool{}
	for _, key := range types {
		table, ok := snapshotTables[key]
		if !ok {
			return nil, fmt.Errorf("unknown ontology type %q", key)
		}
		if !seen[table] {
			seen[table] = true
			args = append(args, "--table", table)
		}
	}
	if len(seen) > 0 {
		label = "Importing the chosen ontologies from the prebuilt snapshot..."
	}
	return []ManagementInvocation{{Label: label, Command: "import_mobile_snapshot", Args: args}}, nil
}

var everythingOrder = []string{"species", "tissue", "humanDisease", "subcellularLoc", "msVocab", "unimod"}

func ontologyLimitArgs(options models.LoadOntologiesOptions) []string {
	if options.NoLimit {
		return []string{"--no-limit"}
	}
	if options.Limit > 0 {
		return []string{fmt.Sprintf("--limit=%d", options.Limit)}
	}
	return nil
}

func OntologyLoadPlan(options models.LoadOntologiesOptions, everything bool) ([]ManagementInvocation, error) {
	if options.Source == OntologySourceSnapshot {
		return snapshotPlan(options.Types)
	}
	limit := ontologyLimitArgs(options)
	if len(options.Types) == 0 {
		plan := []ManagementInvocation{{
			Label:   "Loading OBO ontologies (MONDO, UBERON, NCBI, ChEBI, PSIMS, Cell)...",
			Command: "load_ontologies",
			Args:    limit,
		}}
		if everything {
			for _, key := range everythingOrder {
				plan = append(plan, separateLoaders[key])
			}
		}
		return plan, nil
	}

	plan := make([]ManagementInvocation, 0, len(options.Types))
	seen := map[string]bool{}
	for _, key := range options.Types {
		if seen[key] {
			continue
		}
		seen[key] = true
		if name, ok := oboOntologies[key]; ok {
			plan = append(plan, ManagementInvocation{
				Label:   fmt.Sprintf("Loading %s...", name),
				Command: "load_ontologies",
				Args:    append([]string{"--ontology=" + key}, limit...),
			})
			continue
		}
		if loader, ok := separateLoaders[key]; ok {
			plan = append(plan, loader)
			continue
		}
		return nil, fmt.Errorf("unknown ontology type %q", key)
	}
	return plan, nil
}
