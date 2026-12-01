@url:http://127.0.0.1:4791/frames.html
Feature: A cross-origin frame is entered

  Scenario: Click inside it
    When I click "Cross button"
    Then I should see "cross clicked"
