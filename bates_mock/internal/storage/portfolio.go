package storage

import (
	"bates_mock/internal/models"
	"encoding/json"
	"fmt"
	"os"
)

// SavePortfolio saves portfolio to JSON file
func SavePortfolio(filename string, portfolio *models.Portfolio) error {
	data, err := json.MarshalIndent(portfolio, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to marshal portfolio: %w", err)
	}

	if err := os.WriteFile(filename, data, 0644); err != nil {
		return fmt.Errorf("failed to write portfolio file: %w", err)
	}

	return nil
}

// LoadPortfolio loads portfolio from JSON file
func LoadPortfolio(filename string) (*models.Portfolio, error) {
	data, err := os.ReadFile(filename)
	if err != nil {
		return nil, fmt.Errorf("failed to read portfolio file: %w", err)
	}

	var portfolio models.Portfolio
	if err := json.Unmarshal(data, &portfolio); err != nil {
		return nil, fmt.Errorf("failed to unmarshal portfolio: %w", err)
	}

	return &portfolio, nil
}
