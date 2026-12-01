@url:http://127.0.0.1:4791/checkboxes.html
Feature: A box is picked by its caption

  Scenario: Checkboxes without labels
    When I uncheck "checkbox 2"
    Then "checkbox 2" should be unchecked
    When I check "checkbox 1"
    Then "checkbox 1" should be checked
    And "checkbox 2" should be unchecked

  Scenario: A full-width caption leads to the field under it
    Then the Number field should be "42"
    When I enter "7" in the Number field
    Then the Number field should be "7"
