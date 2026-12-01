@url:http://127.0.0.1:4791/hover_local.html
Feature: A pointer acts on what is under it inside a local frame

  Scenario: Self-replacing and redrawn links in a local frame
    When I click the "Swap me" link
    Then I should see "clicked"
    When I click the "Ticker" link
    Then I should see "ticked"
